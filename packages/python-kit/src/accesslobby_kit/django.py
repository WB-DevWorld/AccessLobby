"""Django: ``path("auth/<str:step>", accesslobby_view(kit))`` adds the three addresses. Django's own CSRF check stays on."""
from __future__ import annotations

from collections.abc import Callable

from django.http import HttpRequest, HttpResponse

from .kit import AccessLobby


def accesslobby_view(kit: AccessLobby) -> Callable[[HttpRequest, str], HttpResponse]:
    def view(request: HttpRequest, step: str) -> HttpResponse:
        reply = kit.handle(step, request.method or "GET", request.META.get("QUERY_STRING", ""), request.COOKIES, request.headers.get("Origin"), request.POST)
        response = HttpResponse(reply.body, status=reply.status)
        for name, value in reply.headers:
            if name == "Set-Cookie":
                response.cookies.load(value)
            else:
                response[name] = value
        return response

    return view
