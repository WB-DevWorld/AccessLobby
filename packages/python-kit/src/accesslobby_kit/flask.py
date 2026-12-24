"""Flask: ``app.register_blueprint(accesslobby_blueprint(kit))`` adds the three ``/auth`` addresses."""
from __future__ import annotations

from flask import Blueprint, Response, request

from .kit import AccessLobby


def accesslobby_blueprint(kit: AccessLobby, prefix: str = "/auth") -> Blueprint:
    blueprint = Blueprint("accesslobby", __name__, url_prefix=prefix)

    @blueprint.route("/<step>", methods=["GET", "POST"])
    def step(step: str) -> Response:
        reply = kit.handle(step, request.method, request.query_string.decode("latin-1"), request.cookies, request.headers.get("Origin"), request.form)
        return Response(reply.body, reply.status, reply.headers)

    return blueprint
