"""
Automated Background Job Worker for Northstar HR.

Drains queued jobs (SEND_EMAIL, etc.) on a configurable polling interval and runs
periodic maintenance tasks (PRUNE_SESSIONS, EXPIRE_OFFERS) every hour.

Can run either:
  1. In-process inside FastAPI lifespan when ENABLE_BACKGROUND_WORKER=true (single-container deploys)
  2. As a standalone worker process: `python -m backend.worker` (multi-container / horizontal scaling)
"""
from __future__ import annotations

import asyncio
import signal
import time

from backend.config import get_settings
from backend.jobs import _execute_single_job, process_pending_jobs
from backend.logging_config import logger

MAINTENANCE_INTERVAL_SECONDS = 3600  # 1 hour


def _run_maintenance_cycle() -> None:
    try:
        prune_res = _execute_single_job("PRUNE_SESSIONS", {})
        expire_res = _execute_single_job("EXPIRE_OFFERS", {})
        logger.info("Scheduled maintenance completed | prune=%s | expire=%s", prune_res, expire_res)
    except Exception as exc:
        logger.warning("Scheduled maintenance skipped/failed: %s", exc)


async def run_worker_loop(stop_event: asyncio.Event) -> None:
    settings = get_settings()
    interval = max(5, int(settings.background_worker_interval_seconds))
    last_maintenance = 0.0
    logger.info("Background job worker loop started | poll_interval=%ss", interval)

    while not stop_event.is_set():
        try:
            result = await asyncio.to_thread(process_pending_jobs, 25)
            if result["processed"] or result["failed"]:
                logger.info("Background worker cycle | processed=%d | failed=%d", result["processed"], result["failed"])

            now = time.monotonic()
            if now - last_maintenance >= MAINTENANCE_INTERVAL_SECONDS:
                await asyncio.to_thread(_run_maintenance_cycle)
                last_maintenance = now
        except Exception as exc:
            logger.warning("Background worker cycle error: %s", exc)

        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval)
        except asyncio.TimeoutError:
            continue

    logger.info("Background job worker loop stopped cleanly")


def main() -> None:
    stop_event = asyncio.Event()

    async def _runner() -> None:
        loop = asyncio.get_running_loop()
        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except NotImplementedError:
                pass
        await run_worker_loop(stop_event)

    try:
        asyncio.run(_runner())
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
