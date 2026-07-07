# CRB 动态做线 · OR-Tools 求解服务（任务 B）

Google OR-Tools 的 CVRP 全局优化器，**与前端贪心并存**。单独的 Python 服务（**不进 Vercel serverless**，避免体积/超时），前端通过 HTTP `POST /solve` 调用。

## 它做什么

- **节点 = 微区**（质心，demand = 件数）。微区不可拆 → 节点级即锁死「整体进一条线」。
- **按 pool 分别求解**（NJ 一次、DMV 一次）→ 天然满足硬池，绝不跨池。
- **冻结线**（`behavior=locked`，CP03）由前端预先抽出，不进求解器；若误传入，本服务原样作为独立线返回。
- **容量 = max**；下限 min 用「最小车队（`num_vehicles = ceil(总件/max)`，全部被用满）+ 软下限惩罚 `SetCumulVarSoftLowerBound`」逼满。
- **软子区**：跨 subzone 的弧加 `subzone_penalty`（NJ↔NYC、MD↔VA），solver 自行权衡是否破例（默认不混、凑不满必要时可混）。
- **hold 留仓**：每个微区 `AddDisjunction([node], hold_penalty)`，纳入代价 > penalty 则丢弃 = 留仓。
- **距离矩阵**：v1 = haversine × 1.3（弯路系数）。`solver.py` 里 `distance_provider` 是预留接口，v2 换 OSRM / Mapbox Matrix 时同签名替换即可。
- **同时输出分组 + 线内站点顺序**（`seq`），顺便实现了贪心还没做的排序（将来替代 Onfleet）。

## 本地运行

```bash
cd solver_service
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# macOS/Linux:
# source .venv/bin/activate
pip install -r requirements.txt

# 启动服务
uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

健康检查：`GET http://localhost:8000/health` → `{"status":"ok"}`

用真实样本（293 件）直接验证求解核心（无需起服务）：

```bash
python test_solve.py
```

## API

### `POST /solve`

请求：

```json
{
  "pool": "NJ",
  "depot": { "lat": 40.486, "lng": -74.452 },
  "microzones": [
    { "id": "SJ01", "vol": 17, "lat": 40.21, "lng": -74.76, "sub": "NJ", "beh": "free" }
  ],
  "params": {
    "min": 33, "target": 42, "max": 50,
    "hold_penalty": 100000, "subzone_penalty": 50000, "time_limit": 8
  }
}
```

响应：

```json
{
  "routes": [
    { "id": 1, "microzones": ["SJ02","SJ01","DL01"], "vol": 50, "seq": ["SJ02","SJ01","DL01"] }
  ],
  "held": ["BK01"],
  "stats": {
    "pool": "NJ", "n_routes": 5, "total_vol": 227, "avg": 45.4,
    "min_load": 38, "max_load": 50, "under_min": 0, "over_max": 0,
    "held": 0, "total_distance_mi": 802.1, "num_vehicles_offered": 5
  }
}
```

> 前端**分池各调一次**（NJ、DMV 各一次），depot 用对应池坐标：
> - NJ：`40.486, -74.452`（2801 US-130, North Brunswick, NJ 08902）
> - DMV：`39.2904, -76.6122`（巴尔的摩占位，地址待定）

## 参数调优（penalty 单位 = 距离 cost；内部距离 = 英里 × 100）

| 参数 | 作用 | 调大 | 调小 |
|---|---|---|---|
| `subzone_penalty` | 跨软子区（NYC↔NJ、VA↔MD）的代价 | 更严格分开 | 更易合并 |
| `hold_penalty` | 丢弃（留仓）一个微区的代价 | 几乎不 hold（保守，不误丢核心） | 更易把远点留仓 |
| `time_limit` | 求解时限（秒） | 解更优、更慢 | 更快、可能次优 |
| `SOFT_LB_COEF`（solver.py 常量） | 每短 1 件低于 min 的惩罚 | 更逼满下限 | 更宽松 |

v2 计划：`hold_penalty` 随已 hold 天数递增（避免无限 hold 踩 SLA）；距离矩阵换真实路网。

## 部署（Railway / Render / Cloud Run）

启动命令：

```bash
uvicorn main:app --host 0.0.0.0 --port $PORT
```

- 前端只暴露该服务的 HTTP URL（不放任何密钥）；OR-Tools 调用全部走后端 / 该服务。
- 单池求解时限默认 8s，符合验收「单池 < 10s」。

## 验收对照（同一份揽收样本，293 件）

| 算法 | 不满线(<33) | 硬池违规 | 超载 | 说明 |
|---|---|---|---|---|
| 现有贪心 | 2 | 0 | 0 | 逐条封口产生尾巴 |
| 改进贪心 | 1 | 0 | 0 | 仅剩 NYC 因 61 件 / max 50 被迫拆 2 线的 1 条 |
| OR-Tools | 0 | 0 | 0 | 软边界破例（NYC 并入 NJ 邻线）后消除全部不满线 |

满足验收要求：`不满线 OR-Tools ≤ 改进贪心 ≤ 现有贪心`；硬池违规 = 0；无超载；冻结线独立不变。
