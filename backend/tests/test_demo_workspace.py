import asyncio
import base64
import json
import unittest
from datetime import date, datetime, timezone
import zlib
import httpx2 as httpx
from app.main import app
from app import auth
from app.database import get_db
from app.time_utils import manila_today


class DemoWorkspaceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://test')
        self.state = None

    async def asyncTearDown(self):
        await self.client.aclose()

    async def call(self, path, method='GET', payload=None, role='owner'):
        response = await self.client.post('/demo-workspace', json={'path': path, 'method': method, 'payload': payload, 'state': self.state, 'role': role})
        self.assertEqual(response.status_code, 200, response.text[:200])
        data = response.json()
        self.state = data['state']
        return data

    async def test_market_register_uses_event_date_and_excludes_cancelled_sales_and_tips(self):
        from sqlalchemy import create_engine
        from sqlalchemy.orm import Session
        from app import models
        from app.demo_sandbox import sales_register

        with Session(create_engine("sqlite://")) as db:
            for model in (models.ResellerOrder, models.MarketEvent, models.MarketEventSale):
                model.__table__.create(db.get_bind())
            for number, status in enumerate(("Active", "Cancelled"), 1):
                db.add(models.MarketEvent(id=number, name="Example", event_date="2026-12-01",
                                          location="Sample", status=status))
                db.add(models.MarketEventSale(id=number, event_id=number, payment_method="Cash",
                                              total_amount=31.25, tip_amount=5, is_preorder=True,
                                              preorder_payment_status="Unpaid"))
            db.flush()
            row = dict(channel="Market", number=1, day="2026-12-01", cents=3125, paid=False)
            self.assertEqual(sales_register(db), [row])
            db.get(models.MarketEventSale, 1).preorder_payment_status = "Paid"
            self.assertEqual(sales_register(db), [dict(row, paid=True)])
            db.get(models.MarketEvent, 1).is_deleted = True
            self.assertEqual(sales_register(db), [])

    async def test_sales_register_is_owner_only_and_uses_session_invoices(self):
        path = "/dashboard/sales-register"
        self.assertEqual((await self.call(path))["data"], [])
        for role, method in [("staff", "GET"), ("owner", "POST")]:
            response = await self.client.post("/demo-workspace", json={
                "path": path, "method": method, "role": role, "state": self.state,
            })
            self.assertEqual(response.status_code, 403)
        day = date.today().isoformat()
        order = (await self.call("/resellers/orders", "POST", {
            "reseller_name": "Sample buyer", "order_date": day, "tax_rate": 0,
            "items": [{"sku": "PESTO-180", "quantity": 2}],
        }))["data"]
        row = {"channel": "Wholesale", "number": order["id"], "day": day,
               "cents": round(order["grand_total"] * 100), "paid": False}
        self.assertEqual((await self.call(path))["data"], [row])
        await self.call(f"/resellers/orders/{order['id']}/pay", "POST")
        self.assertEqual((await self.call(path))["data"], [dict(row, paid=True)])
        self.state = None
        self.assertEqual((await self.call(path))["data"], [])

    async def test_original_read_screens_are_backed_by_isolated_sample_database(self):
        for path in ['/products', '/raw-ingredients', '/warehouses', '/warehouses/stocks', '/costing/analysis', '/costing/recipes', '/production/catalog', '/production/plans', '/dashboard/summary', '/consignment/partners', '/resellers/orders', '/tasks/cleaning', '/tasks/maintenance', '/timesheets', '/timesheets/calculator', '/gift-sets', '/gift-sets/overhead-rates', '/users', '/market-events', '/preorders', '/preorders/forms', '/suppliers', '/consignment/analytics', '/books/dashboard', '/books/transactions', '/books/ready-to-write', '/books/templates']:
            with self.subTest(path=path):
                self.assertEqual((await self.call(path))['status'], 200)
        self.assertNotIn(get_db, app.dependency_overrides)
        self.assertNotIn(auth.get_current_user, app.dependency_overrides)

    async def test_mutations_persist_only_in_supplied_workspace_and_staff_permissions_hold(self):
        created = await self.call('/tasks/cleaning', 'POST', {'task_name': 'Fictional regression task', 'frequency': 'Daily'})
        self.assertEqual(created['status'], 200)
        self.assertIn('Fictional regression task', str((await self.call('/tasks/cleaning'))['data']))
        isolated = await self.client.post('/demo-workspace', json={'path': '/tasks/cleaning'})
        self.assertNotIn('Fictional regression task', str(isolated.json()['data']))
        denied = await self.call('/users', role='staff')
        self.assertEqual(denied['status'], 403)
        self.assertNotIn('hashed_password', str(denied['data']))

    async def test_parallel_visitors_cannot_share_records(self):
        async def visitor(name):
            r = await self.client.post('/demo-workspace', json={'path': '/tasks/cleaning', 'method': 'POST', 'payload': {'task_name': name, 'frequency': 'Daily'}})
            return r.json()
        a, b = await asyncio.gather(visitor('Visitor A sample'), visitor('Visitor B sample'))
        for state, own, other in [(a['state'], 'Visitor A sample', 'Visitor B sample'), (b['state'], 'Visitor B sample', 'Visitor A sample')]:
            r = await self.client.post('/demo-workspace', json={'path': '/tasks/cleaning', 'state': state})
            self.assertIn(own, str(r.json()['data']))
            self.assertNotIn(other, str(r.json()['data']))

    async def test_stock_sale_consignment_and_production_use_original_business_rules(self):
        today = date.today().isoformat()
        async def stock():
            rows = (await self.call('/products'))['data']
            return next(row['warehouse_stock'] for row in rows if row['sku'] == 'PESTO-180')
        self.assertEqual(await stock(), 60)
        invoice = await self.call('/resellers/orders', 'POST', {'reseller_name': 'Sample integration buyer', 'order_date': today, 'tax_rate': 0, 'items': [{'sku': 'PESTO-180', 'quantity': 3}]})
        self.assertEqual(invoice['status'], 200, invoice['data'])
        self.assertEqual(await stock(), 57)
        delivery = await self.call('/consignment/deliveries', 'POST', {'partner_id': 1, 'delivery_date': today, 'items': [{'sku': 'PESTO-180', 'target_qty': 2, 'outlet': 'Sample café'}]})
        self.assertEqual(delivery['status'], 200, delivery['data'])
        self.assertEqual(await stock(), 55)
        produced = await self.call('/production/plans/complete', 'POST', {'plan_date': today, 'targets': [{'sku': 'PESTO-180', 'outlet': 'General', 'target_qty': 4}]})
        self.assertEqual(produced['status'], 200, produced['data'])
        self.assertEqual(await stock(), 59)
        exported = await self.call('/sample-export')
        self.assertEqual(exported['status'], 200)
        self.assertTrue(exported['data']['tables']['reseller_orders'])
        self.assertNotIn('hashed_password', json.dumps(exported['data']))
        again = await self.call('/production/plans/complete', 'POST', {'plan_date': today, 'targets': [{'sku': 'PESTO-180', 'outlet': 'General', 'target_qty': 4}]})
        self.assertEqual(again['status'], 200)
        self.assertEqual(await stock(), 59)

    async def test_a_batch_uses_up_jars_and_labels_that_are_costed_once(self):
        async def stock():
            rows = (await self.call('/raw-ingredients'))['data']
            return {row['name']: row['available_stock'] for row in rows}
        self.assertEqual((await stock())['Jar'], 200)
        plan = await self.call('/production/forecast', 'POST', {'items': [{'sku': 'PESTO-180', 'outlet': 'Sample cafe', 'quantity': 20}]})
        needed = {row['ingredient_name']: row['total_needed'] for row in plan['data']['material_checklist']}
        self.assertEqual(needed, {'Basil': 2000, 'Olive oil': 1400, 'Jar': 20, 'Jar label': 20})
        done = await self.call('/production/plans/complete', 'POST', {'plan_date': date.today().isoformat(), 'targets': [{'sku': 'PESTO-180', 'outlet': 'General', 'target_qty': 20}]})
        self.assertEqual(done['status'], 200, done['data'])
        after = await stock()
        self.assertEqual((after['Basil'], after['Olive oil'], after['Jar'], after['Jar label']), (18000, 18600, 180, 180))

        saved = (await self.call('/costing/sku/PESTO-180'))['data']
        keys = ('ingredient_type', 'raw_ingredient_id', 'sub_sku', 'base_qty', 'base_unit')
        draft = {key: saved[key] for key in ('yield_weight', 'yield_unit', 'portion_size', 'portion_unit', 'notes')}
        draft['ingredients'] = [{key: row[key] for key in keys} for row in saved['ingredients']]
        preview = (await self.call('/costing/sku/PESTO-180/preview', 'POST', draft))['data']
        for answer in (saved, preview):
            self.assertEqual((answer['calculated_batch_cost'], answer['calculated_portion_cost']), (79, 79))

    async def test_only_the_owner_opens_consignment(self):
        today = date.today().isoformat()
        order = {'partner_id': 1, 'delivery_date': today, 'items': [{'sku': 'PESTO-180', 'target_qty': 20, 'outlet': 'Sample cafe'}]}
        created = await self.call('/consignment/deliveries', 'POST', order)
        delivery = f"/consignment/deliveries/{created['data']['id']}"
        item = f"/consignment/delivery-items/{created['data']['items'][0]['id']}"
        sold = await self.call(item, 'PUT', {'units_sold': 18, 'qty_pulled_out': 2})
        self.assertEqual((sold['data']['reseller_price_snapshot'], sold['data']['sales_revenue']), (216, 3888))
        opened = (await self.call(delivery))['data']['items'][0]
        self.assertEqual((opened['cost_per_unit_snapshot'], opened['net_profit']), (79, 2308))
        for path, method, payload in (
            ('/consignment/partners', 'GET', None), ('/consignment/analytics', 'GET', None),
            ('/consignment/partners/1/deliveries', 'GET', None), (delivery, 'GET', None),
            ('/consignment/deliveries', 'POST', order), (item, 'PUT', {'units_sold': 1, 'qty_pulled_out': 0}),
            (f'{delivery}/pay', 'POST', None), (delivery, 'DELETE', None),
        ):
            with self.subTest(path=path, method=method):
                self.assertEqual((await self.call(path, method, payload, 'staff'))['status'], 403)

    async def test_first_screen_opens_with_complete_sample_figures(self):
        summary = (await self.call('/dashboard/summary?period=week'))['data']
        kpis = summary['owner_weekly']['kpis']
        sales = kpis['weekly_net_sales']
        self.assertGreater(sales['value'], 0)
        self.assertIsNotNone(sales['change_pct'])
        self.assertGreater(kpis['weekly_food_cost']['value'], 0)
        self.assertGreater(kpis['contribution_profit']['value'], 0)
        self.assertEqual(kpis['pending_collectibles']['value'], sales['value'])
        recipes = (await self.call('/costing/analysis'))['data']
        self.assertNotIn('source is missing', json.dumps(recipes))

    async def test_wholesale_orders_need_a_real_date(self):
        order = {'reseller_name': 'Sample buyer', 'items': [{'sku': 'PESTO-180', 'quantity': 1}]}
        for day, status in (('2026-13-45', 422), ('2027-02-29', 422), ('', 422), (date.today().isoformat(), 200)):
            with self.subTest(day=day):
                answer = await self.call('/resellers/orders', 'POST', dict(order, order_date=day))
                self.assertEqual(answer['status'], status)

    async def test_only_the_owner_sees_ingredient_costs_when_planning(self):
        for role in ('owner', 'staff'):
            is_owner = role == 'owner'
            forecast = (await self.call('/production/forecast', 'POST', {'items': [{'sku': 'PESTO-180', 'quantity': 20, 'outlet': 'General'}]}, role))['data']
            basil = next(row for row in forecast['material_checklist'] if row['ingredient_name'] == 'Basil')
            self.assertEqual(basil['total_needed'], 2000)
            self.assertEqual('estimated_cost' in basil, is_owner)
            self.assertEqual('total_estimated_raw_material_cost' in forecast, is_owner)
            for ingredient in forecast['scaled_recipes'][0]['scaled_ingredients']:
                self.assertEqual('calculated_cost' in ingredient, is_owner)

            projection = (await self.call('/mrp/projections', role=role))['data'][0]
            self.assertIn('available_stock', projection)
            self.assertEqual('cost_per_unit' in projection, is_owner)

            draft = await self.call('/mrp/draft-po', 'POST', {'supplier_id': 1, 'items': [{'ingredient_id': 1, 'quantity': 2}]}, role)
            if not is_owner:
                self.assertEqual(draft['status'], 403)
                continue
            self.assertEqual(draft['status'], 200, draft['data'])
            line = draft['data']['items'][0]
            self.assertEqual((line['ingredient_name'], line['quantity']), ('Basil', 2))
            self.assertEqual((line['pack_price'], line['subtotal'], draft['data']['grand_total']), (300, 300, 300))

    async def test_draft_purchase_order_is_priced_by_whole_packs(self):
        ingredient = next(row for row in (await self.call('/raw-ingredients'))['data'] if row['name'] == 'Basil')
        self.assertEqual((ingredient['price'], ingredient['net_weight']), (300, 1000))
        for quantity, packs, cost in ((2, 1, 300), (1000, 1, 300), (1001, 2, 600), (2500, 3, 900)):
            with self.subTest(quantity=quantity):
                order = (await self.call('/mrp/draft-po', 'POST', {'supplier_id': 1, 'items': [{'ingredient_id': ingredient['id'], 'quantity': quantity}]}))['data']
                item = order['items'][0]
                self.assertEqual((item['quantity'], item['packs_to_buy'], item['subtotal'], order['grand_total']), (quantity, packs, cost, cost))
        empty = await self.call('/mrp/draft-po', 'POST', {'supplier_id': 1, 'items': [{'ingredient_id': ingredient['id'], 'quantity': 0}]})
        self.assertEqual(empty['status'], 422)

    async def test_books_open_with_a_closed_month_and_follow_the_review_steps(self):
        month = manila_today().strftime('%Y-%m')
        stats = (await self.call(f'/books/dashboard?year_month={month}'))['data']
        self.assertEqual((stats['for_review_count'], stats['needs_correction_count'], stats['ready_to_write_count']), (2, 1, 2))
        waiting = next(row for row in (await self.call('/books/transactions'))['data'] if row['status'] == 'For Review')
        url = f"/books/transactions/{waiting['id']}/review"
        self.assertEqual((await self.call(url, 'POST', {'action': 'approve'}, 'staff'))['status'], 403)
        self.assertEqual((await self.call(url, 'POST', {'action': 'approve'}))['data']['status'], 'Approved')
        locked = next(row for row in (await self.call('/books/transactions'))['data'] if row['status'] == 'Locked')
        denied = await self.call(f"/books/transactions/{locked['id']}", 'PUT', {'amount': 1})
        self.assertEqual(denied['status'], 400)
        self.assertIn('locked', denied['data']['detail'])

    async def test_the_books_register_downloads_as_a_spreadsheet(self):
        import io
        import openpyxl
        answer = (await self.call('/books/reports/register?format_type=excel'))['data']
        sheet = openpyxl.load_workbook(io.BytesIO(base64.b64decode(answer['file']))).active
        self.assertEqual(sheet.max_row, 9)

    async def test_daily_tally_turns_remaining_counts_into_sales_once(self):
        event = (await self.call('/market-events/1'))['data']
        start = {row['sku']: row['quantity'] for row in event['allocations']}
        self.assertEqual((start['PESTO-180'], start['IC-MANGO']), (12, 30))
        tally = {'client_reference': 'sample-tally-1', 'counted_at': datetime.now(timezone.utc).isoformat(),
                 'lines': [{'sku': 'PESTO-180', 'remaining_count': 9}, {'sku': 'IC-MANGO', 'remaining_count': 30}]}
        for _ in range(2):
            saved = await self.call('/market-events/1/tally', 'POST', tally)
            self.assertEqual(saved['status'], 200, saved['data'])
            self.assertEqual((saved['data']['total_sold_units'], saved['data']['recorded_sales_count']), (3, 1))
        left = {row['sku']: row['quantity'] for row in (await self.call('/market-events/1'))['data']['allocations']}
        self.assertEqual((left['PESTO-180'], left['IC-MANGO']), (9, 30))
        self.assertEqual((await self.call('/dashboard/sales-register'))['data'][0]['cents'], 72000)

    async def test_file_imports_are_closed(self):
        for path in ('/books/import/preview', '/books/import/commit', '/timesheets/upload'):
            response = await self.client.post('/demo-workspace', json={'path': path, 'method': 'POST'})
            self.assertEqual(response.status_code, 400)

    async def test_outside_connections_and_untrusted_state_are_rejected(self):
        for path in ['https://example.invalid', '/auth/refresh', '/backup', '/sheet-sync/check', '/push/test', '/demo-workspace', '//example.invalid/products']:
            response = await self.client.post('/demo-workspace', json={'path': path})
            self.assertEqual(response.status_code, 400)
        bad = base64.b64encode(zlib.compress(json.dumps({'raw_ingredients; DROP TABLE users': []}).encode())).decode()
        response = await self.client.post('/demo-workspace', json={'path': '/products', 'state': bad})
        self.assertEqual(response.status_code, 400)
        bomb = base64.b64encode(zlib.compress(b'a' * 2_000_001)).decode()
        response = await self.client.post('/demo-workspace', json={'path': '/products', 'state': bomb})
        self.assertEqual(response.status_code, 400)
        self.assertEqual((await self.call('/products'))['status'], 200)
