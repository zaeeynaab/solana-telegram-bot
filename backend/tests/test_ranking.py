from datetime import datetime

from app.engines.ranking import score_wallets
from app.models import SmartWallet, SmartWalletCall

NOW = datetime(2026, 11, 29)


def w(addr, calls, profit, checked=NOW):
    return SmartWallet(wallet=addr, calls_traded=calls, total_profit_usd=profit, last_checked_at=checked,
                       first_collected_at=NOW, tags=[], flags=[])


def test_min_data_and_formula():
    a, b, c = w("A", 5, 10000), w("B", 1, 50000), w("C", 10, 100000)
    calls = {"A": [SmartWalletCall(wallet="A", mint="m", profit_usd=v) for v in (5000, 6000, -1000)]}
    rows = {r["wallet"]: r for r in score_wallets([a, b, c], calls, NOW)}
    assert rows["B"]["ranked"] is False and rows["B"]["score"] is None  # one trade is not enough
    assert rows["C"]["factors"]["profit"] == 40.0 and rows["C"]["factors"]["breadth"] == 30.0
    assert rows["A"]["factors"]["consistency"] == round(20 * 2 / 3, 2)
    assert rows["C"]["score"] > rows["A"]["score"]
    assert rows["A"]["avg_realized_profit_per_call"] == 2000
