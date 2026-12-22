"""
stock.py - inventory and sales compared with purchases (Phase 5).

  * negative stock on hand
  * items received (GRN) or sold that are missing from the inventory file
  * items sold below their average purchase price (margin leakage)
"""
import pandas as pd

from app.audit.common import amt, first, money, qty, rows_of


def _key(frame, use_code):
    return frame["item_code_key"] if use_code else frame["item_name_key"]


def _choose(*frames):
    frames = [frame for frame in frames if frame is not None and len(frame)]
    return all(frame["item_code_key"].notna().mean() >= 0.8 for frame in frames)


def _avg_price(frame):
    ok = frame["price"].notna() & frame["qty"].notna() & (frame["qty"] > 0)
    if not ok.any():
        return None
    return float((frame.loc[ok, "price"] * frame.loc[ok, "qty"]).sum() / frame.loc[ok, "qty"].sum())


def check_stock(stock, grn, sales, po, inv, findings):
    if stock is not None:
        negative = stock[stock["stock"] < 0]
        for _index, row in negative.iterrows():
            findings.add("negative_stock", f"{row['item'] or 'An item'} shows {qty(row['stock'])} units on hand. Stock can't be below zero: "
                         "issues may have been booked without receipts.", item=row["item"], rows=rows_of(negative.loc[[_index]]))
        for source, frame, verb in (("goods receipts", grn, "received"), ("sales", sales, "sold")):
            if frame is None or not len(frame):
                continue
            use_code = _choose(stock, frame)
            known = set(_key(stock, use_code).dropna())
            keys = _key(frame, use_code)
            missing = frame[keys.notna() & ~keys.isin(known)]
            for key, group in missing.groupby(_key(missing, use_code), sort=False):
                findings.add("item_not_in_inventory",
                             f"{first(group['item'])} was {verb} ({qty(group['qty'].sum())} units in the {source} file) but is not in the inventory file.",
                             item=first(group["item"]), rows=rows_of(group))

    if sales is not None and len(sales):
        cost_frame = po if po is not None and len(po) else inv
        if cost_frame is None or not len(cost_frame):
            return
        use_code = _choose(sales, cost_frame)
        sales_price = sales.copy()
        sales_price["price"] = sales_price["price"].where(sales_price["price"].notna(),
                                                          sales_price["amount"] / sales_price["qty"].where(sales_price["qty"] > 0))
        for key, group in sales_price.groupby(_key(sales_price, use_code), sort=False):
            costs = cost_frame[_key(cost_frame, use_code) == key]
            cost, price = _avg_price(costs), _avg_price(group)
            if cost and price is not None and price < cost - 0.005:
                sold = group["qty"].sum()
                findings.add("sold_below_cost",
                             f"{first(group['item'])} sold at {amt(price)} on average but costs {amt(cost)} to buy "
                             f"({qty(sold)} units, about {amt((cost - price) * sold)} below cost).",
                             item=first(group["item"]), amount=(cost - price) * sold, rows=rows_of(group),
                             details={"average_sale_price": money(price), "average_cost": money(cost)})
