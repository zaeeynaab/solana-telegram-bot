import pytest
from fastapi.testclient import TestClient

from app import db
from app.collectors.ingest import upsert_call
from app.main import bootstrap, create_app

from .conftest import M1, M2, W1, call_rec


@pytest.fixture
def api():
    bootstrap()
    with db.SessionLocal() as s:
        upsert_call(s, call_rec(M1, "AGENT", smc=25), endpoint="/v1/calls", backfill=False)
        upsert_call(s, call_rec(M2, "BBB", smc=0, peak=2.4, status="measured"), endpoint="/v1/calls", backfill=False)
        s.commit()
    with TestClient(create_app()) as c:
        yield c


def test_narrative_crud_and_classification(api):
    r = api.post("/api/narratives", json={"name": "My Theme", "keywords": ["bbb"]})
    assert r.status_code == 201
    nid = r.json()["id"]
    assert api.post("/api/narratives", json={"name": "My Theme"}).status_code == 409
    assert api.patch(f"/api/narratives/{nid}", json={"name": "Renamed"}).json()["name"] == "Renamed"
    sug = api.get(f"/api/narratives/{nid}/suggestions").json()
    assert sug["verified"] is False and sug["suggestions"][0]["mint"] == M2
    assert api.get(f"/api/narratives/{nid}").json()["token_count"] == 0  # suggestions are not members
    assert api.post(f"/api/narratives/{nid}/tokens", json={"mint": M2, "evidence": sug["suggestions"][0]["evidence"]}).status_code == 201
    d = api.get(f"/api/narratives/{nid}").json()
    assert d["token_count"] == 1 and d["hit_rate"] == 1.0 and d["tokens"][0]["method"] == "suggestion_confirmed"
    assert api.post(f"/api/narratives/{nid}/tokens", json={"mint": "bad"}).status_code == 422
    assert api.delete(f"/api/narratives/{nid}/tokens/{M2}").status_code == 204
    assert api.delete(f"/api/narratives/{nid}").status_code == 204


def test_seeded_narratives(api):
    names = {n["name"] for n in api.get("/api/narratives").json()}
    assert {"AI Agents", "DePIN", "Memecoins", "Political and Social Narratives"} <= names


def test_tokens_search_sort_detail(api):
    r = api.get("/api/tokens", params={"q": "agent"}).json()
    assert r["total"] == 1 and r["items"][0]["mint"] == M1
    r = api.get("/api/tokens", params={"sort": "smart_money", "min_smart_money": 1}).json()
    assert [i["mint"] for i in r["items"]] == [M1]
    d = api.get(f"/api/tokens/{M1}").json()
    assert d["call"]["smart_money_count"] == 25 and d["history"] and "live_price" in d["unavailable"]
    assert api.get("/api/tokens/bad!").status_code == 400


def test_wallets_and_seed_phrase_rejected(api):
    seed = " ".join(["abandon"] * 12)
    assert api.post("/api/wallets", json={"address": W1, "note": seed}).status_code == 422
    assert api.post("/api/wallets", json={"address": "0xabc"}).status_code == 422
    r = api.post("/api/wallets", json={"address": W1, "name": "Whale", "labels": ["vc"], "note": "watch"})
    assert r.status_code == 201 and r.json()["activity_available"] is False
    assert api.patch(f"/api/wallets/{W1}", json={"following": False, "labels": ["a", "b"]}).json()["labels"].__len__() == 2
    assert api.post(f"/api/wallets/{W1}/notes", json={"body": "second"}).status_code == 201
    assert len(api.get(f"/api/wallets/{W1}").json()["notes"]) == 2
    assert api.delete(f"/api/wallets/{W1}").status_code == 204


def test_watchlists(api):
    wid = api.post("/api/watchlists", json={"name": "WL", "kind": "token"}).json()["id"]
    r = api.post(f"/api/watchlists/{wid}/items", json={"ref": M1})
    assert r.status_code == 201 and r.json()["items"][0]["token"]["symbol"] == "AGENT"
    assert api.post(f"/api/watchlists/{wid}/items", json={"ref": M1}).status_code == 409


def test_feed_filters(api):
    items = api.get("/api/feed", params={"event_type": "smart_money_entry"}).json()["items"]
    assert len(items) == 1 and items[0]["mint"] == M1 and items[0]["token"]["symbol"] == "AGENT"


def test_alert_rules_update_and_validation(api):
    rules = api.get("/api/alerts/rules").json()
    assert rules["unsupported"] == []
    assert {"tracked_wallet_buy", "tracked_wallet_sell", "wallet_cluster"} <= {r["alert_type"] for r in rules["rules"]}
    r = api.put("/api/alerts/rules/new_peak", json={"enabled": True, "params": {"min_multiple": 3}})
    assert r.json()["enabled"] is True and r.json()["params"]["min_multiple"] == 3
    assert api.put("/api/alerts/rules/new_peak", json={"params": {"bogus": 1}}).status_code == 422
    assert api.put("/api/alerts/rules/wallet_cluster", json={"enabled": True}).status_code == 200
    assert api.put("/api/alerts/rules/nonexistent", json={"enabled": True}).status_code == 404
    assert api.post("/api/alerts/test").status_code == 400  # telegram not configured


def test_settings_validation(api):
    assert api.put("/api/settings", json={"intervals": {"sync_changes": 1}}).status_code == 422
    r = api.put("/api/settings", json={"intervals": {"sync_changes": 15}, "event_thresholds": {"smart_money_min": 30}})
    assert r.json()["intervals_minutes"]["sync_changes"] == 15 and r.json()["event_thresholds"]["smart_money_min"] == 30


def test_exports(api):
    r = api.get("/api/export/calls.csv")
    assert r.status_code == 200 and M1 in r.text and "attachment" in r.headers["content-disposition"]
    j = api.get("/api/export/call_snapshots.json").json()
    assert len(j["rows"]) == 2
    assert api.get("/api/export/nope.csv").status_code == 404


def test_overview_and_status(api):
    o = api.get("/api/overview").json()
    assert o["counts"]["calls"] == 2 and o["counts"]["calls_with_smart_money"] == 1
    st = api.get("/api/status").json()
    assert st["data"]["mode"] == "historical" and st["telegram_configured"] is False
