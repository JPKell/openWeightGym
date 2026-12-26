"""Schema-driven plugin management in the existing WeightRoom process."""

from __future__ import annotations

import json
from typing import Any
from urllib.parse import quote

from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.routing import Route

from plugins._installer import bundle
from plugins._registry import LEVELS
from plugins._sdk import AdapterError


def build_routes(registry, controller, for_people, page, go, typed, for_api):
    """Bind plugin UI actions to WeightRoom authentication, CSRF checks and page rendering."""

    def manager(person: Any) -> None:
        """Require the effective permission; a superuser marker cannot override an explicit removal."""
        if "front-manage-plugins" not in person.can:
            raise AdapterError("You may not manage plugins.", 403, "permission_denied")

    def principal(person):
        """Use a stable identity for activity ownership, including an authorized offline cookie."""
        return {**person.me, "name": person.name, "identity": person.me.get("identity", person.name), "can": person.can}

    def base(plugin, instance=""):
        """Build only slug-based page URLs; public model names are data, never path components."""
        return "/plugins/" + plugin + ("/instances/" + instance if instance else "")

    def fields(manifest: Any, values: dict[str, Any]) -> list[dict[str, Any]]:
        """Describe all schema properties for a generic settings form."""
        return [{"key": key, "schema": prop, "value": values.get(key, prop.get("default", ""))}
                for key, prop in manifest.schema.get("properties", {}).items()]

    def when(value: Any) -> str | None:
        """A recorded time as UTC ISO 8601, or None."""
        from weightroom.settings_views import instant
        return instant(value) if value else None

    async def body_of(request: Any) -> dict[str, Any]:
        """The JSON object a console form sent."""
        try:
            body = json.loads(await request.body() or b"{}")
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise AdapterError("Send a JSON object.", 400, "invalid_settings")
        return body

    async def plugins_api(request, person):
        """`GET /api/v1/plugins`: the plugin folders, valid or not, with enablement, version, instance count and
        capabilities (or why the folder is invalid), and when authorization was last synchronized. Runs no plugin code."""
        manager(person)
        status = registry.auth.status()
        return JSONResponse({
            "synchronized_at": when(status.get("synchronized_at")),
            "plugins": [{"id": one["id"], "name": one["name"], "valid": one["valid"], "enabled": one["enabled"],
                         "version": one.get("version", ""), "instances": len(one.get("instances", {})),
                         "capabilities": one.get("capabilities", []), "error": one.get("error", "")} for one in registry.scan()],
        }, headers={"cache-control": "no-store"})

    async def plugin_api(request, person):
        """`GET /api/v1/plugins/{plugin}`: one plugin, whether it is enabled and its instances, each with its address,
        enablement, desired and applied settings revisions, a pending adapter restart and its last error.
        `POST` with `{"enabled": true | false}` enables or disables it; turnstile reads it on the next request."""
        manager(person)
        plugin = request.path_params["plugin"]
        manifest = registry.manifest(plugin)
        if request.method == "POST":
            registry.enable(plugin, (await body_of(request)).get("enabled"))
            return JSONResponse({"said": "Saved."})
        state = registry.state(plugin)
        return JSONResponse({
            "id": manifest.id, "name": manifest.name, "enabled": state["enabled"],
            "instances": [{"name": name, "url": config["url"], "enabled": config["enabled"], "revision": config["revision"],
                           "applied_revision": config["applied_revision"], "restart_required": bool(config.get("restart_required")),
                           "error": config.get("error", "")} for name, config in state["instances"].items()],
        }, headers={"cache-control": "no-store"})

    def instance_view(manifest: Any, instance: str) -> dict[str, Any]:
        """One instance (or a new one's defaults) as its page draws it."""
        config: dict[str, Any] = registry.instance(manifest.id, instance) if instance else {
            "settings": {}, "enabled": False, "url": "http://127.0.0.1:8450", "models": {}, "health": {},
            "revision": 0, "applied_revision": 0, "max_sensitivity": "normal"}
        health: dict[str, Any] = {"interval": 30, **{key: False for key in ("enabled", "allow_start", "allow_restart", "auto_start", "auto_restart")}, **config["health"]}
        return {
            "plugin": {"id": manifest.id, "name": manifest.name, "capabilities": sorted(manifest.capabilities)},
            "instance": instance, "url": config["url"], "enabled": config["enabled"], "sensitivity": config.get("max_sensitivity", "normal"),
            "revision": config["revision"], "applied_revision": config["applied_revision"],
            "restart_required": bool(config.get("restart_required")), "error": config.get("error", ""), "health": health,
            "health_result": config.get("health_result"), "health_checked_at": when(config.get("health_checked_at")),
            "fields": fields(manifest, config["settings"]),
            "models": [{"profile": profile, "label": model.get("label", profile), "alias": model["alias"], "enabled": model["enabled"],
                        "available": model.get("available", True)} for profile, model in config["models"].items()],
            "levels": list(LEVELS),
        }

    async def instance_api(request, person):
        """`GET /api/v1/plugins/{plugin}/instances/{instance}`: one adapter instance (`new` for a new one's defaults):
        its connection, its plugin-specific settings by the manifest's schema, health and recovery, and its public models.

        `POST` with `{"do": …}`: `save` (`instance` for a new one, `url`, `enabled`, `sensitivity`, `settings` by key: true
        or false for a boolean, text for a string, JSON text otherwise; `health`: the switches and `interval`) saves the
        settings and asks the adapter to apply them; `model` (`profile`, `alias`, `enabled`), `add-model` (`profile`),
        `discover`, `sync`, `health`, `start` and `restart` do that one thing. A refusal is the suite's error (422 for
        settings the adapter or the schema refuses)."""
        manager(person)
        plugin = request.path_params["plugin"]
        named = request.path_params["instance"]
        manifest = registry.manifest(plugin)
        if request.method == "GET":
            return JSONResponse(instance_view(manifest, "" if named == "new" else named), headers={"cache-control": "no-store"})
        body = await body_of(request)
        instance = str(body.get("instance", "")).strip() if named == "new" else named
        action = body.get("do", "save")
        said = "Saved."
        if action == "save":
            typed_in = body.get("settings", {})
            if not isinstance(typed_in, dict):
                raise AdapterError("Send settings as an object.", 400, "invalid_settings")
            values: dict[str, Any] = {}
            for key, prop in manifest.schema.get("properties", {}).items():
                kind = prop.get("type")
                raw = typed_in.get(key, "")
                try:
                    if kind == "boolean":
                        values[key] = raw is True
                    elif kind == "string":
                        values[key] = str(raw)
                    elif str(raw).strip():
                        values[key] = json.loads(str(raw))
                    elif "default" in prop:
                        values[key] = prop["default"]
                except ValueError:
                    raise AdapterError(key + ": expected JSON or a number.", 400, "invalid_settings") from None
            health = body.get("health", {})
            if not isinstance(health, dict):
                raise AdapterError("Send health as an object.", 400, "invalid_settings")
            try:
                interval = int(health.get("interval") or 30)
            except (ValueError, TypeError):
                raise AdapterError("Health interval must be an integer.", 400, "invalid_settings") from None
            policy: dict[str, Any] = {key: health.get(key) is True for key in ("enabled", "allow_start", "allow_restart", "auto_start", "auto_restart")}
            policy["interval"] = interval
            registry.save_instance(plugin, instance, str(body.get("url", "")), values, enabled=body.get("enabled") is True,
                                   health=policy, sensitivity=str(body.get("sensitivity", "normal")))
            try:
                await controller.sync(plugin, instance)
                said = "Saved locally and applied by the adapter."
            except AdapterError:
                said = "Saved locally. Remote settings are pending; turnstile will synchronize on reconnection."
        elif action == "model":
            registry.model(plugin, instance, str(body.get("profile", "")), str(body.get("alias", "")).strip(), body.get("enabled") is True)
        elif action == "add-model":
            registry.add_model(plugin, instance, str(body.get("profile", "")).strip())
        elif action == "discover":
            await controller.discover(plugin, instance)
            said = "Profiles/models refreshed. New entries start disabled."
        elif action == "sync":
            await controller.sync(plugin, instance)
            said = "Remote settings synchronized."
        elif action == "health":
            await controller.health(plugin, instance)
            said = "Health checked."
        elif action in ("start", "restart"):
            await controller.control(plugin, instance, action)
            said = "Requested Hermes/service " + action + "."
        else:
            raise AdapterError("Unknown plugin action.", 400, "invalid_action")
        return JSONResponse({"said": said, "instance": instance})

    async def installer(request, person):
        """Download a private, instance-paired Linux bundle; never place it in static assets."""
        manager(person)
        plugin, instance = request.path_params["plugin"], request.path_params["instance"]
        return Response(bundle(registry, plugin, instance), media_type="application/gzip",
            headers={"content-disposition": f'attachment; filename="suite-{plugin}-{instance}-linux.tar.gz"', "cache-control": "no-store"})

    async def activity_api(request, person):
        """`GET /api/v1/plugins/activity`: retained plugin activity the caller may read, for the React Plugin logs.

        Reads the page's own address: `q`, `user`, `instance`, `outcome`, `session`, `period` (`all`, `24`, `168` hours),
        `sort`, `direction`, `limit`, `page` and `record` (the inspected record; the newest on the page when absent or
        not found). Answers `records`, `selected`, `filters`, `choices`, `summary` (`total`, `completed`, `failed`,
        `interrupted`), `retained` and `paging` (`limit`, `page`, `pages`, `total`, `sizes`). `export=csv` streams the
        whole filtered set; `export=json` downloads the inspected record. Needs `front-plugins`, `front-manage-plugins`
        or `see-log`; every filter runs inside the registry's ownership scope.
        """
        from loadcoach import suite_errors
        from weightroom.pagination import controls, pagination
        from weightroom.plugin_activity import options, public_record, csv_lines

        if not set(person.can) & {"front-plugins", "front-manage-plugins", "see-log"}:
            return suite_errors.error_response(403, "forbidden", "You may not read adaptor activity.")
        limit, current = controls(request.query_params)
        user = principal(person)
        values, filters = options(request.query_params)
        ordering = {key: values[key] for key in ("sort", "direction")}
        if request.query_params.get('export') == 'csv':
            async def exported():
                """Stream authorized plugin activity through the shared CSV formatter."""
                for line in csv_lines(registry.activity_export(user, filters=filters, **ordering)):
                    yield line
            return StreamingResponse(exported(), media_type='text/csv', headers={
                'content-disposition': 'attachment; filename="plugin-logs.csv"', 'cache-control': 'no-store',
                'x-content-type-options': 'nosniff'})
        selected = None
        if requested := request.query_params.get('record'):
            try:
                identifier = int(requested)
                if not 0 < identifier < 2**63:
                    identifier = -1
            except ValueError:
                identifier = -1
            found = registry.activity(user, 1, filters={**filters, 'id': identifier})
            selected = found[0] if found else None
        if request.query_params.get('export') == 'json':
            if not selected:
                return suite_errors.error_response(404, "not_found", "Plugin record not found.")
            return JSONResponse(public_record(selected), headers={'cache-control': 'no-store',
                'content-disposition': 'attachment; filename="plugin-record.json"', 'x-content-type-options': 'nosniff'})
        summary = registry.activity_summary(user, filters)
        total = summary['total']
        current = min(current, max(1, (total + limit - 1) // limit))
        uses = registry.activity(user, limit, (current - 1) * limit, filters=filters, **ordering)
        selected = selected or (uses[0] if uses else None)
        paging = pagination('/plugins/activity', {}, total, limit, current)
        return JSONResponse({
            "records": [public_record(use) for use in uses],
            "selected": public_record(selected) if selected else None,
            "filters": values, "choices": registry.activity_choices(user), "summary": summary,
            "retained": registry.activity_count(user),
            "paging": {key: paging[key] for key in ("limit", "page", "pages", "total", "sizes")},
            "may_manage": "front-manage-plugins" in person.can,
        }, headers={'cache-control': 'no-store'})

    def route(path, handler, methods=None):
        """Keep WeightRoom's cookie checks; a plugin refusal is the suite's error, its 400 a 422."""
        from loadcoach import suite_errors

        async def checked(request, person):
            """Translate plugin validation failures into the suite's error shape."""
            try:
                return await handler(request, person)
            except AdapterError as problem:
                # A plugin whose manifest cannot be read is not one to manage here: Not found, as its page was.
                status = 404 if problem.code == "invalid_plugin" else 422 if problem.status == 400 and problem.code != "invalid_action" else problem.status
                code = {403: "forbidden", 404: "not_found", 422: "validation_failed"}.get(status, "bad_request" if status < 500 else "dependency_unavailable")
                return suite_errors.error_response(status, code, str(problem))
        return Route(path, for_api(checked), methods=methods or ["GET"])

    async def installer_checked(request, person):
        """The installer download, refused with the shared page."""
        try:
            return await installer(request, person)
        except AdapterError as problem:
            return page(request, "refused.html", person, status=problem.status, why=str(problem))

    return [Route("/api/v1/plugins/activity", for_api(activity_api)),
            route("/api/v1/plugins", plugins_api),
            route("/api/v1/plugins/{plugin}", plugin_api, ["GET", "POST"]),
            route("/api/v1/plugins/{plugin}/instances/{instance}", instance_api, ["GET", "POST"]),
            Route("/plugins/{plugin}/instances/{instance}/installer", for_people(installer_checked))]
