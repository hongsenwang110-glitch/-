"""本地验证：用真实揽收样本（pickup_sample，293 件）直接调用 solver.solve。

运行（在 solver_service 目录，已激活 venv 并 pip install -r requirements.txt）：
    python test_solve.py

会按 pool 聚合微区、分池求解，打印每池线路 + hold + 指标。
"""
import csv
import json
import os
import math

import solver

HERE = os.path.dirname(__file__)
PACK = os.path.dirname(HERE)

DEPOT = {"NJ": {"lat": 40.486, "lng": -74.452},
         "DMV": {"lat": 39.2904, "lng": -76.6122}}


def load_zip_base():
    zb = {}
    with open(os.path.join(PACK, "crb_region_base.csv"), newline="", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            zb[r["zip5"]] = r
    return zb


def aggregate():
    zb = load_zip_base()
    counts = json.load(open(os.path.join(PACK, "_sample_counts.json")))["counts"]
    mz = {}
    for z, c in counts.items():
        d = zb.get(z)
        if not d or not d.get("lat") or not d.get("lng"):
            continue
        m = mz.setdefault(d["microzone"], {
            "id": d["microzone"], "pool": d["pool"], "sub": d["subzone"],
            "beh": d["behavior"], "vol": 0, "_zips": []})
        m["vol"] += c
        m["_zips"].append((float(d["lat"]), float(d["lng"]), c))
    for m in mz.values():
        w = sum(z[2] for z in m["_zips"])
        m["lat"] = sum(z[0] * z[2] for z in m["_zips"]) / w
        m["lng"] = sum(z[1] * z[2] for z in m["_zips"]) / w
        del m["_zips"]
    return list(mz.values())


def main():
    P = {"min": 33, "target": 42, "max": 50,
         "hold_penalty": 100000, "subzone_penalty": 50000, "time_limit": 8,
         "max_miles": 250}
    mz = aggregate()

    # 冻结线（locked）预先抽出
    locked = [m for m in mz if m["beh"] == "locked"]
    free = [m for m in mz if m["beh"] != "locked"]
    by_pool = {}
    for m in free:
        by_pool.setdefault(m["pool"], []).append(m)

    print(f"微区数 {len(mz)} ｜ free {len(free)} ｜ locked {len(locked)}\n")

    for pool, items in by_pool.items():
        res = solver.solve(pool, items, DEPOT.get(pool, DEPOT["NJ"]), P)
        s = res["stats"]
        print(f"===== 池 {pool} =====")
        print(f"  线数 {s['n_routes']} ｜ 总件 {s['total_vol']} ｜ 均载 {s['avg']:.1f} "
              f"｜ 区间 {s['min_load']}-{s['max_load']} ｜ 不满线 {s['under_min']} "
              f"｜ 超载 {s['over_max']} ｜ hold {s['held']} ｜ 距离 {s['total_distance_mi']}mi")
        for r in res["routes"]:
            print(f"    线路{r['id']:>2} vol={r['vol']:>3}  {' -> '.join(r['seq'])}")
        if res["held"]:
            print(f"    HOLD 留仓: {', '.join(res['held'])}")
        print()

    if locked:
        print("冻结线（独立，不进求解器）:")
        for m in locked:
            print(f"    {m['id']} vol={m['vol']}")


if __name__ == "__main__":
    main()
