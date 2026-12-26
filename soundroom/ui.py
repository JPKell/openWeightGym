"""SoundRoom browser pages and narrow authenticated proxies into openWeightGym's existing APIs."""
from contextlib import suppress
from urllib.parse import quote, urlsplit

from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from loadcoach import observability as observation
from loadcoach import suite_errors
from soundroom.front import Front
from loadcoach.platform_services import PlatformServices
from loadcoach.setting_catalog import entries


def routes(for_people, page, ask, model_api, settings=None, platform=None, content_limits=None, *, for_api=None, web_page=None):
    """Keep browser credentials server-side and reuse the ordinary session authority."""
    from loadcoach.content_limits import ContentLimits
    content_limits = content_limits or ContentLimits()
    current_settings = settings if callable(settings) else lambda: settings
    services = platform or (lambda: PlatformServices.from_settings(current_settings()))
    def defaults():
        """The administrator's first choices for the audio pages."""
        return {kind: getattr(current_settings(), "audio_" + kind + "_model", "") for kind in ("lyrics", "music", "sound", "speech", "transcription")}

    async def music(request, person):
        """Render the private music window."""
        return page(request, "soundroom_music.html", person, mode="music", audio=defaults())

    async def sounds(request, person):
        """Render the private sound-effects window."""
        return page(request, "soundroom_music.html", person, mode="sound", audio=defaults())

    async def speech(request, person):
        """Render private voice generation and the saved voice library."""
        return page(request, "soundroom_speech.html", person, mode="speech", audio=defaults())

    async def preferences(request, person):
        """Render the person's own audio choices."""
        return page(request, "soundroom_preferences.html", person)

    DEFAULTS = tuple((entry.name, entry.label, entry.help) for entry in entries('weightroom') if entry.page == 'audio')

    async def system_api(request, person):
        """`GET /api/v1/system/audio`: the default audio models for the React Audio settings page: one section of
        weightroom's audio settings (each a choice of the installed models of its kind, or the first available), saved
        through `POST /api/v1/settings/weightroom`, and each node's audio runtime: available, or why not."""
        from loadcoach import suite_errors
        from weightroom.app import ServiceUnavailable
        from weightroom.display import node_label
        from loadcoach.settings import written
        from weightroom.settings_views import instant, row_view
        if "manage-settings" not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not change settings.")
        found = None
        with suppress(ServiceUnavailable):
            found = await ask("GET", "/loadcoach/settings", person.key)
        settings_now = next((one["settings"] for one in found.json().get("programs", []) if one["program"] == "weightroom"), []) if found is not None and found.is_success else []
        current = {one["name"]: one for one in settings_now}
        available_defaults = [field for field in DEFAULTS if
                              (services().speech if field[0] in ('audio_speech_model', 'audio_transcription_model') else services().audio)]
        catalogue = None
        with suppress(ServiceUnavailable):
            catalogue = await ask('GET', '/v1/models', person.key)
        available = catalogue.json().get('data', []) if catalogue is not None and catalogue.is_success else []
        rows = []
        for name, _, _ in available_defaults:
            kind = name.removeprefix('audio_').removesuffix('_model')
            kinds = {'speech': ('speech', 'clone', 'design')}.get(kind, (kind,))
            offered = [row['id'] for row in available
                       if (row.get('audio_profile', {}).get('kind') in kinds
                           if kind != 'lyrics' else not row.get('audio_profile') and not row.get('image_workflow')
                           and not row.get('capabilities', {}).get('embedding'))]
            setting = {**current.get(name, {'name': name, 'value': '', 'when': 'now'}),
                       'choices': [(written(''), 'First available model'), *((written(model), model) for model in offered)], 'select': True}
            rows.append(row_view(setting, 'weightroom'))
        listed = None
        with suppress(ServiceUnavailable):
            listed = await ask("GET", "/turnstile/machines", person.key)
        nodes = []
        for name in [one["name"] for one in listed.json().get("machines", [])] if listed is not None and listed.is_success else []:
            # Each node says whether its audio engine is there; one not answering says why not.
            engines = None
            with suppress(ServiceUnavailable):
                engines = await ask("GET", "/turnstile/machines/" + quote(name, safe="") + "/engines", person.key)
            audio = [one for one in (engines.json().get("engines", []) if engines is not None and engines.is_success else []) if one.get("id") in ("audiocpp", "whispercpp")]
            nodes.append({"name": name, "label": node_label(name), "available": any(one.get("available") for one in audio),
                          "why": '; '.join(one.get('why', '') for one in audio if one.get('why')) or 'not answering'})
        section = {'key': 'default-models', 'title': 'Default models', 'open': True, 'needs_restart': False,
                   'programs': [{'program': 'weightroom', 'restart_control': True, 'settings': rows,
                                 'pending_since': min((when for row in current.values() if row['name'] in {r['name'] for r in rows}
                                                       and (when := instant(row.get('pending_since')))), default=None)}]} if rows else None
        return JSONResponse({'section': section, 'nodes': nodes, 'may_restart': 'restart-services' in person.can},
                            headers={'cache-control': 'no-store'})

    async def models_api(request, person):
        """`GET /api/v1/audio-models`: what the React Audio models page starts from: the compute nodes (`name`, `state`,
        `accepting_work`) and whether Platform services offer music and sound (`audio`) and voices and understanding
        (`speech`). Each node's models come from `GET /soundroom-models?node=`, the files from `GET /model-files`, a
        save goes to `POST /soundroom-models?node=` and install progress is `GET /soundroom-installations?install=`.
        Needs `manage-models`."""
        if "manage-models" not in person.can:
            return suite_errors.error_response(403, "forbidden", "Your account may not manage audio models.")
        answer = await ask("GET", "/turnstile/machines", person.key)
        nodes = answer.json().get("machines", []) if answer.is_success else []
        return JSONResponse({"nodes": [{key: node[key] for key in ("name", "state", "accepting_work", "lifecycle") if key in node} for node in nodes],
                             "audio": services().audio, "speech": services().speech}, headers={"cache-control": "no-store"})

    async def proxy(request, person):
        """Forward only allowlisted audio operations using the current server-side session."""
        action = request.path_params["action"]
        if request.method not in ("GET", "HEAD"):
            origin = request.headers.get("origin")
            if origin and urlsplit(origin).netloc != request.headers.get("host"):
                return suite_errors.refusal(403, "Use this site's own audio page.")
        # Explicit shapes keep this proxy from becoming a general management API.
        parts = action.split("/")
        permitted = ((action in ("state", "preferences") and request.method == "GET") or
                     (action in ("assets", "jobs", "voices", "preferences", "lyrics", "transcribe") and request.method == "POST") or
                     (len(parts) == 2 and parts[0] in ("jobs", "assets") and request.method == "POST") or
                     (len(parts) == 2 and parts[0] in ("assets", "voices") and request.method == "DELETE") or
                     (len(parts) == 3 and parts[0] == "voices" and parts[2] == "share" and request.method == "POST") or
                     (len(parts) == 3 and parts[0] == "assets" and parts[2] == "content" and request.method in ("GET", "HEAD")))
        if not permitted:
            return suite_errors.refusal(404, "Unknown audio operation.")
        more = {}
        if len(parts) == 3 and parts[0] == 'assets' and parts[2] == 'content' and request.headers.get('range'):
            more['headers'] = {'range': request.headers['range']}
        if request.method == "POST":
            try:
                more["json"] = await Front.read_json(request, content_limits.for_user(person))
            except (ValueError, TypeError) as problem:
                return suite_errors.refusal(400, str(problem))
            if more["json"].get("temporary"):
                if "unlogged" not in person.can:
                    return suite_errors.refusal(403, "Your account may not use no-log audio.")
                observation.silence()
        if action == 'transcribe':
            # Native recognition and translation outlast the console's short management timeout.
            more['timeout'] = None
        answer = await ask(request.method, "/soundroom/" + action, person.key, params=dict(request.query_params), **more)
        if answer.headers.get("x-suite-audio-temporary") == "1":
            observation.silence()
        if answer.is_error and answer.headers.get("content-type", "").startswith("application/json"):
            return suite_errors.relayed(answer)
        if action == "state" and answer.is_success:
            # The React audio pages read the administrator's first choices and the upload limit here.
            from loadcoach.content_limits import value as limit
            body = {**answer.json(), "defaults": defaults(), "upload_mib": limit(content_limits.for_user(person), "audio_upload_mib")}
            return JSONResponse(body, headers={"cache-control": "no-store", "x-content-type-options": "nosniff",
                                               **({"x-suite-audio-temporary": "1"} if answer.headers.get("x-suite-audio-temporary") == "1" else {})})
        headers = {key: value for key, value in answer.headers.items()
                   if key.lower() in ("content-type", "content-disposition", "content-length", "accept-ranges", "content-range", "x-suite-audio-temporary")}
        headers.update({"cache-control": "no-store", "x-content-type-options": "nosniff"})
        return Response(answer.content, answer.status_code, headers=headers)

    async def inventory(request, person):
        """The selected node's audio models, runtime availability and pinned catalogue."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Model management is required.")
        answer = await model_api(request, person, "GET", "/loadcoach/models")
        if answer.is_error:
            return suite_errors.relayed(answer)
        value = answer.json()
        value['cards'] = value.get('engine_cards', {}).get('audiocpp', value.get('cards', []))
        value["models"] = [one for one in value["models"] if one.get("engine") in ("audiocpp", "whispercpp")]
        value['models'] = [one for one in value['models'] if services().model_enabled(one)]
        engines = await model_api(request, person, "GET", "/loadcoach/engines")
        value["engines"] = engines.json() if engines.is_success else {}
        packages = await model_api(request, person, "GET", "/loadcoach/audio/families")
        value["catalogue"] = packages.json() if packages.is_success else {"families": [], "error": packages.text[:300]}
        value['catalogue']['families'].append({'family': 'whispercpp', 'name': 'whisper.cpp', 'kinds': ['transcription'],
            'description': 'Native Whisper GGML .bin models; multilingual models can translate speech to English.',
            'options': {}, 'note': 'Uses the optional whisper.cpp runtime; session options and companions are unavailable.'})
        value['catalogue']['families'] = [{**family, 'kinds': [kind for kind in family.get('kinds', []) if services().audio_task_enabled(kind)]}
                                          for family in value['catalogue'].get('families', [])]
        return JSONResponse(value, headers={"cache-control": "no-store"})

    async def installations(request, person):
        """Report the requested installation jobs without leaving the Audio studio."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Model management is required.")
        wanted = set(request.query_params.getlist('install'))
        if len(wanted) > 1000:
            return suite_errors.refusal(400, "Too many installation jobs.")
        if not wanted:
            return JSONResponse({"installations": []})
        answer = await ask('GET', '/turnstile/artifacts/distributions', person.key)
        if answer.is_error:
            return suite_errors.relayed(answer)
        fields = {'id', 'name', 'machine', 'state', 'file', 'done', 'of', 'why'}
        jobs = [{key: value for key, value in job.items() if key in fields}
                for job in answer.json().get('distributions', [])
                if job.get('id') in wanted and job.get('kind') == 'model-install']
        return JSONResponse({"installations": jobs}, headers={"cache-control": "no-store"})

    async def model_save(request, person):
        """Validate the audio envelope before updating the selected compute node."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Model management is required.")
        try:
            body = await Front.read_json(request, content_limits.for_user(person))
            name, settings = body["name"], body["settings"]
            if not isinstance(name, str) or not isinstance(settings, dict) or settings.get("engine") not in ("audiocpp", "whispercpp"):
                raise ValueError("Choose an audio model name and settings.")
            if not services().model_enabled(settings):
                return suite_errors.refusal(403, 'This audio task is disabled in Platform services.')
            destinations = body.get('machines')
            if destinations is not None and (not body.get('new') or not isinstance(destinations, list) or not destinations
                or len(destinations) > 100 or any(not isinstance(node, str) or not node.strip() for node in destinations)):
                raise ValueError('Choose at least one destination node when adding an audio model.')
            if destinations is not None:
                destinations = list(dict.fromkeys(destinations))
        except (ValueError, KeyError, TypeError) as problem:
            return suite_errors.refusal(400, str(problem))
        answer = await model_api(request, person, "POST", "/loadcoach/models/" + quote(name, safe="/:"),
                                 json=settings, params={"new": "1"} if body.get("new") else {},
                                 prepare_files=bool(body.get("new")), source_machine=body.get("source_machine", ""), machines=destinations)
        return suite_errors.relayed(answer)

    return [Route("/chat/music", for_people(music)),
            Route("/chat/sounds", for_people(sounds)),
            Route("/chat/speech", for_people(speech)),
            Route("/chat/transcribe", for_people(web_page)),
            Route("/account/audio", for_people(preferences)),
            *([Route("/system/audio", for_people(web_page)), Route("/api/v1/system/audio", for_api(system_api))] if for_api and web_page else []),
            *([Route("/models/audio", for_people(web_page)), Route("/api/v1/audio-models", for_api(models_api))] if for_api and web_page else []),
            Route("/soundroom-models", for_people(inventory)),
            Route("/soundroom-models", for_people(model_save), methods=["POST"]),
            Route("/soundroom-installations", for_people(installations)),
            Route("/soundroom-api/{action:path}", for_people(proxy), methods=["GET", "POST", "DELETE"])]
