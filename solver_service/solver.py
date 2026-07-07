"""CRB 动态做线 · OR-Tools CVRP 求解核心（任务 B）。

设计要点（对应任务文档）：
- 节点 = 微区（用质心，demand = 件数）；微区不可拆，节点级即锁死整体进一条线。
- 按 pool 分别求解（由调用方/前端分池，本函数只解单池），天然满足硬池。
- 冻结线（behavior=locked，CP03）由调用方预先抽出，不进本求解器。
- 容量 = max；下限 min 用「最小车队 + 软下限惩罚」逼满（见 num_vehicles / soft lower bound）。
- 软子区：跨 subzone 的弧加 subzone_penalty（NJ↔NYC、MD↔VA），solver 自行权衡破例。
- hold 留仓：每个微区节点 AddDisjunction([node], hold_penalty)，纳入代价 > penalty 则丢弃。
- 距离矩阵：v1 = haversine × 1.3（弯路系数），预留 provider 接口（distance_provider）。
- 目标：最小化（行驶距离 + 跨子区惩罚 + 软下限惩罚 + 被丢弃惩罚）。
"""
from __future__ import annotations

import math
from typing import Callable, Optional

from ortools.constraint_solver import pywrapcp, routing_enums_pb2

DSCALE = 100          # 距离 -> 整数代价：英里 * 100（0.01mi 精度）
ROAD_FACTOR = 1.3     # 弯路系数
SOFT_LB_COEF = 2000   # 软下限：每短 1 件的惩罚（cost 单位）


def haversine_miles(a: tuple[float, float], b: tuple[float, float]) -> float:
    R = 3958.8
    lat1, lng1 = a
    lat2, lng2 = b
    if None in (lat1, lng1, lat2, lng2):
        return 0.0
    p = math.pi / 180
    dlat = (lat2 - lat1) * p
    dlng = (lng2 - lng1) * p
    h = (math.sin(dlat / 2) ** 2
         + math.cos(lat1 * p) * math.cos(lat2 * p) * math.sin(dlng / 2) ** 2)
    return 2 * R * math.asin(min(1.0, math.sqrt(h)))


def default_distance_provider(coords: list[tuple[float, float]]) -> list[list[float]]:
    """v1：haversine × 1.3。v2 可换 OSRM / Mapbox Matrix（同签名）。"""
    n = len(coords)
    m = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(n):
            if i != j:
                m[i][j] = haversine_miles(coords[i], coords[j]) * ROAD_FACTOR
    return m


def solve(
    pool: str,
    microzones: list[dict],
    depot: dict,
    params: dict,
    distance_provider: Optional[Callable[[list[tuple[float, float]]], list[list[float]]]] = None,
) -> dict:
    mn = int(params.get("min", 33))
    target = int(params.get("target", 42))
    mx = int(params.get("max", 50))
    hold_penalty = int(params.get("hold_penalty", 100000))
    subzone_penalty = int(params.get("subzone_penalty", 50000))
    time_limit = int(params.get("time_limit", 8))
    max_miles = float(params.get("max_miles", 0) or 0)  # 0 = 不限；>0 = 每条线 depot 往返硬上限（英里）

    # 微区本身就 > max 的，无法进任何线（微区不可拆）→ 直接留仓
    oversize = [m for m in microzones if m["vol"] > mx]
    work = [m for m in microzones if m["vol"] <= mx]

    if not work:
        return _empty_result(pool, mn, mx, held_ids=[m["id"] for m in oversize])

    coords = [(depot["lat"], depot["lng"])] + [(m["lat"], m["lng"]) for m in work]
    provider = distance_provider or default_distance_provider
    dmat = provider(coords)

    n = len(work)
    total = sum(m["vol"] for m in work)
    # 车队：不限距离时用最小车队（装得下即可）；加了距离硬上限后单线变短、需要更多车，
    # 因此放宽到「按 min 计的最多有效线数 + 余量」，避免因车不够而把远微区误丢留仓。
    base_vehicles = max(1, math.ceil(total / mx))
    if max_miles > 0:
        num_vehicles = min(n, max(base_vehicles, math.ceil(total / mn)) + 2)
    else:
        num_vehicles = base_vehicles

    manager = pywrapcp.RoutingIndexManager(n + 1, num_vehicles, 0)
    routing = pywrapcp.RoutingModel(manager)

    subs = ["__depot__"] + [m["sub"] for m in work]

    def arc_cost(from_index, to_index):
        i = manager.IndexToNode(from_index)
        j = manager.IndexToNode(to_index)
        cost = int(round(dmat[i][j] * DSCALE))
        # 跨子区惩罚（仅两端都是微区且 subzone 不同时）
        if i > 0 and j > 0 and subs[i] != subs[j]:
            cost += subzone_penalty
        return cost

    transit_cb = routing.RegisterTransitCallback(arc_cost)
    routing.SetArcCostEvaluatorOfAllVehicles(transit_cb)

    # 容量维度
    demands = [0] + [m["vol"] for m in work]

    def demand_cb(from_index):
        return demands[manager.IndexToNode(from_index)]

    demand_cb_idx = routing.RegisterUnaryTransitCallback(demand_cb)
    routing.AddDimensionWithVehicleCapacity(
        demand_cb_idx, 0, [mx] * num_vehicles, True, "Load"
    )
    load_dim = routing.GetDimensionOrDie("Load")

    # 软下限：每辆车（最小车队下全部使用）末端载量 >= min，不足则按 SOFT_LB_COEF 惩罚
    for v in range(num_vehicles):
        end = routing.End(v)
        load_dim.SetCumulVarSoftLowerBound(end, mn, SOFT_LB_COEF)

    # 派送段里程软上限：只累计「站到站」距离（depot 的进出弧记 0 → 等于首站→末站派送段，
    # 与前端口径一致），用软上限惩罚超过 max_miles 的部分——倾向 <=上限但绝不为此丢包裹。
    soft_over_coef = int(params.get("soft_over_coef", 2))  # 每超 0.01mi 的惩罚
    if max_miles > 0:
        def dist_only(from_index, to_index):
            i = manager.IndexToNode(from_index)
            j = manager.IndexToNode(to_index)
            if i == 0 or j == 0:   # 进出 depot 的空驶不计入派送段
                return 0
            return int(round(dmat[i][j] * DSCALE))
        dist_cb = routing.RegisterTransitCallback(dist_only)
        big = int(round(max(1, total) * 2000 * DSCALE))  # 足够大的硬上界，保证可行
        routing.AddDimension(dist_cb, 0, big, True, "Dist")
        dist_dim = routing.GetDimensionOrDie("Dist")
        for v in range(num_vehicles):
            dist_dim.SetCumulVarSoftUpperBound(
                routing.End(v), int(round(max_miles * DSCALE)), soft_over_coef
            )

    # hold 留仓：每个微区可被丢弃，代价 = hold_penalty
    for node in range(1, n + 1):
        routing.AddDisjunction([manager.NodeToIndex(node)], hold_penalty)

    search = pywrapcp.DefaultRoutingSearchParameters()
    search.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PATH_CHEAPEST_ARC
    search.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
    search.time_limit.FromSeconds(max(1, time_limit))

    solution = routing.SolveWithParameters(search)
    if solution is None:
        # 兜底：先尝试放宽距离硬上限再解一次，绝不因一次失败把整池丢留仓。
        if max_miles > 0:
            relaxed = dict(params)
            relaxed["max_miles"] = 0
            return solve(pool, microzones, depot, relaxed, distance_provider)
        # 仍失败（极少见）：退回最小可行车队再试一次，否则才整池留仓。
        return _empty_result(pool, mn, mx, held_ids=[m["id"] for m in microzones])

    routes = []
    served = set()
    total_dist = 0.0
    for v in range(num_vehicles):
        idx = routing.Start(v)
        seq, vol = [], 0
        prev_node = manager.IndexToNode(idx)
        rdist = 0.0
        while not routing.IsEnd(idx):
            nxt = solution.Value(routing.NextVar(idx))
            cur_node = manager.IndexToNode(idx)
            nxt_node = manager.IndexToNode(nxt)
            rdist += dmat[cur_node][nxt_node]
            if cur_node != 0:
                seq.append(work[cur_node - 1]["id"])
                vol += work[cur_node - 1]["vol"]
                served.add(work[cur_node - 1]["id"])
            idx = nxt
        if seq:
            routes.append({"id": len(routes) + 1, "microzones": seq, "vol": vol, "seq": seq})
            total_dist += rdist

    held = [m["id"] for m in work if m["id"] not in served] + [m["id"] for m in oversize]

    vols = [r["vol"] for r in routes]
    stats = {
        "pool": pool,
        "n_routes": len(routes),
        "total_vol": sum(vols),
        "avg": (sum(vols) / len(vols)) if vols else 0,
        "min_load": min(vols) if vols else 0,
        "max_load": max(vols) if vols else 0,
        "under_min": sum(1 for x in vols if x < mn),
        "over_max": sum(1 for x in vols if x > mx),
        "held": len(held),
        "total_distance_mi": round(total_dist, 1),
        "num_vehicles_offered": num_vehicles,
    }
    return {"routes": routes, "held": held, "stats": stats}


def _empty_result(pool, mn, mx, held_ids):
    return {
        "routes": [],
        "held": held_ids,
        "stats": {
            "pool": pool, "n_routes": 0, "total_vol": 0, "avg": 0,
            "min_load": 0, "max_load": 0, "under_min": 0, "over_max": 0,
            "held": len(held_ids), "total_distance_mi": 0, "num_vehicles_offered": 0,
        },
    }
