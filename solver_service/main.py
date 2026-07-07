"""CRB 动态做线 · OR-Tools 求解服务（FastAPI）。

启动：
    uvicorn main:app --host 0.0.0.0 --port 8000 --reload

接口：
    POST /solve   单池求解（NJ 一次、DMV 一次，由前端分别调用）
    GET  /health  健康检查

请求 / 响应 schema 见下方 pydantic 模型（与任务文档 7 节一致）。
"""
from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

import solver

app = FastAPI(title="CRB Routing Solver", version="1.0")

# 前端可能从 file:// 或任意 localhost 端口调用，开发期放开 CORS。
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


class Microzone(BaseModel):
    id: str
    vol: int
    lat: float
    lng: float
    sub: str = ""
    beh: str = "free"


class Depot(BaseModel):
    lat: float
    lng: float


class Params(BaseModel):
    min: int = 33
    target: int = 42
    max: int = 50
    hold_penalty: int = 100000
    subzone_penalty: int = 50000
    time_limit: int = 8
    max_miles: float = 0  # 0=不限；>0=每条线 depot 往返总里程硬上限


class SolveRequest(BaseModel):
    pool: str
    microzones: list[Microzone]
    depot: Depot
    params: Params = Field(default_factory=Params)


class RouteOut(BaseModel):
    id: int
    microzones: list[str]
    vol: int
    seq: list[str]


class SolveResponse(BaseModel):
    routes: list[RouteOut]
    held: list[str]
    stats: dict


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/solve", response_model=SolveResponse)
def solve_endpoint(req: SolveRequest):
    # locked（冻结线 CP03）不进求解器；若误传入，原样作为独立线返回。
    locked = [m for m in req.microzones if m.beh == "locked"]
    free = [m.model_dump() for m in req.microzones if m.beh != "locked"]

    result = solver.solve(
        pool=req.pool,
        microzones=free,
        depot=req.depot.model_dump(),
        params=req.params.model_dump(),
    )

    if locked:
        for m in locked:
            result["routes"].append({
                "id": len(result["routes"]) + 1,
                "microzones": [m.id],
                "vol": m.vol,
                "seq": [m.id],
            })

    return result
