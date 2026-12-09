"""Narrative Radar FastAPI application."""
import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import db, services
from .alerts.telegram import ensure_rules
from .api.routes import router
from .api.webhooks import router as webhook_router
from .config import get_settings
from .engines.narratives import seed_narratives

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
FRONTEND_DIST = os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "dist")


def bootstrap() -> None:
    db.init_db()
    with db.SessionLocal() as s:
        seed_narratives(s)
        ensure_rules(s)
        s.commit()


@asynccontextmanager
async def lifespan(app: FastAPI):
    bootstrap()
    if get_settings().scheduler_enabled:
        services.start_scheduler()
    yield
    services.stop_scheduler()
    await services.get_client().aclose()
    services.set_client(None)


def create_app() -> FastAPI:
    app = FastAPI(title="Narrative Radar", version="1.0.0", lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in get_settings().cors_origins.split(",") if o.strip()],
                       allow_methods=["*"], allow_headers=["*"])
    app.include_router(router)
    app.include_router(webhook_router)
    dist = os.path.abspath(FRONTEND_DIST)
    if os.path.isdir(dist):  # serve the built dashboard from the same origin
        app.mount("/assets", StaticFiles(directory=os.path.join(dist, "assets")), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str):
            f = os.path.join(dist, path)
            if path and os.path.isfile(f):
                return FileResponse(f)
            return FileResponse(os.path.join(dist, "index.html"))
    return app


app = create_app()
