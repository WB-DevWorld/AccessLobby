"""FastAPI: ``app.include_router(accesslobby_router(kit))`` adds the three ``/auth`` addresses."""
from __future__ import annotations

from urllib.parse import parse_qsl

from fastapi import APIRouter, Request, Response
from starlette.concurrency import run_in_threadpool

from .kit import AccessLobby, Reply


def to_response(reply: Reply) -> Response:
    """For your own routes that call ``kit.connect`` or ``kit.finish_connection``."""
    response = Response(reply.body, reply.status)
    for name, value in reply.headers:
        if name == "Content-Type":
            response.headers[name] = value
        else:
            response.headers.append(name, value)
    return response


def accesslobby_router(kit: AccessLobby, prefix: str = "/auth") -> APIRouter:
    router = APIRouter(prefix=prefix, include_in_schema=False)

    @router.api_route("/{step}", methods=["GET", "POST"])
    async def step(step: str, request: Request) -> Response:
        body = b""
        async for chunk in request.stream():
            body += chunk
            if len(body) > 65_536:
                return Response("Too large", 413)
        form = dict(parse_qsl(body.decode("latin-1")))
        # The kit waits for AccessLobby, so it runs beside the event loop, not on it.
        reply = await run_in_threadpool(kit.handle, step, request.method, request.url.query, request.cookies, request.headers.get("origin"), form)
        return to_response(reply)

    return router
