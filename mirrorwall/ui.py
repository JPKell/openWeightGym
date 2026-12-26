"""Browser pages and narrow authenticated proxies into openWeightGym's existing APIs."""
import asyncio
import io
import zipfile
from typing import Any
from urllib.parse import quote, urlsplit

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from loadcoach import observability as observation
from loadcoach import suite_errors
from mirrorwall.civitai import BASE_MODEL_GROUPS, MODEL_TYPE_CHOICES
from mirrorwall.front import Front
from mirrorwall.model import check_name, SAMPLERS, SCHEDULERS, SWEEP_FIELDS
from mirrorwall.store import ASSET_ID


async def image_archive(ask, person, asked):
    """Download up to 200 owned images as a ZIP, bounded to 256 MiB of source data.

    Every content read uses the existing owner-scoped API. Archives stay in memory so
    temporary no-log images never acquire an on-disk export.
    """
    identifiers = asked.get('ids')
    if (not isinstance(identifiers, list) or not 1 <= len(identifiers) <= 200 or
        any(not isinstance(one, str) or not ASSET_ID.fullmatch(one) for one in identifiers)):
        return JSONResponse({'error': {'message': 'Select between 1 and 200 images to download.'}}, 400)
    headers = {'content-disposition': 'attachment; filename="images.zip"',
               'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff'}
    total = 0
    with io.BytesIO() as content:
        with zipfile.ZipFile(content, 'w', compression=zipfile.ZIP_STORED) as archive:
            for identifier in dict.fromkeys(identifiers):
                answer = await ask('GET', '/mirrorwall/assets/' + identifier + '/content', person.key)
                if answer.headers.get('x-suite-image-temporary') == '1':
                    observation.silence()
                    headers['x-suite-image-temporary'] = '1'
                if not answer.is_success:
                    return Response(answer.content, answer.status_code, media_type='application/json',
                                    headers={'cache-control': 'private, no-store'})
                suffix = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp'}.get(
                    answer.headers.get('content-type', '').split(';')[0])
                if suffix is None:
                    return JSONResponse({'error': {'message': 'Select image assets for this download.'}}, 400)
                total += len(answer.content)
                if total > 256 * 2**20:
                    return JSONResponse({'error': {'message': 'Selected images exceed 256 MiB. Download a smaller selection.'}}, 400)
                archive.writestr(identifier + suffix, answer.content)
        return Response(content.getvalue(), media_type='application/zip', headers=headers)


def routes(for_people, page, ask, model_api, platform=None, *, for_api=None, web_page=None):
    """Keep browser credentials server-side and reuse the ordinary session authority."""
    def relayed(answer: suite_errors.Answer) -> Response:
        """An upstream JSON answer, passed on; a refusal that names no `code` is given the suite's shape (its message kept)."""
        if answer.is_success:
            return Response(answer.content, answer.status_code, media_type="application/json", headers={"cache-control": "no-store"})
        try:
            if answer.json()["error"]["code"]:
                return Response(answer.content, answer.status_code, media_type="application/json", headers={"cache-control": "no-store"})
        except (ValueError, KeyError, TypeError):
            pass
        return suite_errors.relayed(answer, "The control node did not answer. Try again.")

    async def media_api(request: Request, person: Any) -> Response:
        """`GET /api/v1/media-models?kind=image|video`: what the React Images and Video model pages start from. `manage`
        (the account may set up models, `manage-models`) and `graph_manage` (may open advanced workflows), the sampler and
        scheduler names, `downloads` (Platform services offer Hugging Face and Civitai), and for video each family's
        `label`, `defaults` and `limits` from the request contracts. Models come from `GET /mirrorwall-models` or
        `/video-models`, files from `GET /model-files` and workflows from `GET /mirrorwall-api/workflows`. Any account
        may open the image page's workflows (`/models/images/workflows`); video needs `manage-models`."""
        kind = request.query_params.get("kind", "image")
        if kind not in ("image", "video"):
            return suite_errors.refusal(400, "Ask for kind image or video.")
        manage = "manage-models" in person.can
        if kind == "video" and not manage:
            return suite_errors.refusal(403, "Your account may not manage video models.")
        from loadcoach.platform_services import VIDEO_FAMILIES
        from mirrorwall.video import defaults, limits
        profiles = {family: {"label": family, "defaults": defaults({"sdcpp": {"family": family}}), "limits": limits({})}
                    for family in VIDEO_FAMILIES} if kind == "video" else {}
        return JSONResponse({"kind": kind, "manage": manage, "graph_manage": kind == "image" and "manage-workflows" in person.can,
                             "samplers": list(SAMPLERS), "schedulers": list(SCHEDULERS), "video_profiles": profiles,
                             "downloads": platform().downloads if platform else True}, headers={"cache-control": "no-store"})

    async def studio(request, person):
        """Render the private image-generation window."""
        return page(request, "mirrorwall_studio.html", person, image_samplers=SAMPLERS, image_schedulers=SCHEDULERS, sweep_fields=SWEEP_FIELDS)

    async def graphs(request, person):
        """Render the Stage lanes editor for advanced image workflows; data comes from /mirrorwall-api/graphs."""
        if "manage-workflows" not in person.can:
            return page(request, "refused.html", person, status=403, why="Your account may not manage image workflows.")
        return page(request, "mirrorwall_graphs.html", person, open_graph=request.query_params.get("workflow", ""),
                    from_preset=request.query_params.get("preset", ""))

    async def samplers(request, person):
        """Render the sampler comparison: one prompt through every chosen scheduler and sampler, with a synchronized-zoom viewer."""
        if "manage-models" not in person.can:
            return page(request, "refused.html", person, status=403, why="Your account may not manage image models.")
        from mirrorwall.front import COMPARISON_IMAGES
        return page(request, "mirrorwall_samplers.html", person, samplers=SAMPLERS, schedulers=SCHEDULERS, limit=COMPARISON_IMAGES)

    async def videos(request,person):
        """Render the private video Canvas with capability-filtered model and input controls."""
        return page(request,'video_studio.html',person,video_samplers=SAMPLERS,video_schedulers=SCHEDULERS)

    async def video_proxy(request,person):
        """Forward allowlisted private video operations with the current server-side session key."""
        action=request.path_params.get('action','state')
        if request.method!='GET':
            origin=request.headers.get('origin')
            if origin and urlsplit(origin).netloc!=request.headers.get('host'):
                return suite_errors.refusal(403, "Use this site's own video page.")
        parts=action.split('/')
        if action=='state' and request.method=='GET':
            unlogged='unlogged' in person.can
            models,jobs,me=await asyncio.gather(ask('GET','/v1/models',person.key),ask('GET','/v1/videos',person.key,params={'limit':100}),
                                                ask('GET','/loadcoach/me',person.key) if unlogged else asyncio.sleep(0))
            if not models.is_success or not jobs.is_success:
                return JSONResponse({'error':{'message':'Video inventory or history is unavailable.'}},503)
            if jobs.headers.get('x-suite-image-temporary')=='1':
                observation.silence()
            return JSONResponse({'models':[one for one in models.json().get('data',[]) if one.get('capabilities',{}).get('video_generation')],
                                 'jobs':jobs.json().get('data',[]),'history_has_more':jobs.json().get('has_more',False),
                                 # As Images and Audio offer it: the account may, and the live compute policy allows no-log work.
                                 'can_unlogged':bool(unlogged and me is not None and me.is_success and me.json().get('chat',{}).get('unlogged',False))},
                                headers={'cache-control':'no-store'})
        target=None
        if action=='jobs' and request.method in ('GET','POST'):
            target='/v1/videos'
        elif len(parts)==2 and parts[0]=='jobs' and request.method in ('GET','DELETE'):
            target='/v1/videos/'+quote(parts[1],safe='')
        elif len(parts)==3 and parts[0]=='jobs' and parts[2] in ('content','cancel','poster') and request.method==('GET' if parts[2]=='content' else 'POST'):
            target='/v1/videos/'+quote(parts[1],safe='')+'/'+parts[2]
        elif action=='assets' and request.method=='POST':
            target='/mirrorwall/assets'
        elif len(parts)==3 and parts[0]=='assets' and parts[2]=='content' and request.method=='GET':
            target='/mirrorwall/assets/'+quote(parts[1],safe='')+'/content'
        if not target:
            return suite_errors.refusal(404, 'Unknown video operation.')
        more={}
        if request.method=='POST':
            try:
                more['json']=await Front.read_json(request)
            except (ValueError,TypeError) as problem:
                return suite_errors.refusal(400, str(problem))
            if more['json'].get('temporary'):
                if 'unlogged' not in person.can:
                    return suite_errors.refusal(403, 'Your account may not use no-log video.')
                observation.silence()
        if request.headers.get('range'):
            more['headers']={'range':request.headers['range']}
        answer=await ask(request.method,target,person.key,params=dict(request.query_params),**more)
        if answer.headers.get('x-suite-image-temporary')=='1':
            observation.silence()
        if answer.is_error and answer.headers.get('content-type','').startswith('application/json'):
            return relayed(answer)
        headers={key:value for key,value in answer.headers.items() if key.lower() in
                 ('content-type','content-disposition','accept-ranges','content-range','x-suite-image-temporary')}
        return Response(answer.content,answer.status_code,headers={**headers,'cache-control':'no-store','x-content-type-options':'nosniff'})

    async def proxy(request, person):
        """Forward only allowlisted image operations using the current server-side session."""
        action = request.path_params["action"]
        if request.method not in ("GET", "HEAD"):
            origin = request.headers.get("origin")
            if origin and urlsplit(origin).netloc != request.headers.get("host"):
                return suite_errors.refusal(403, "Use this site's own image page.")
        # Explicit shapes prevent this proxy from becoming a general management API.
        parts = action.split("/")
        permitted = ((action in ("state", "preferences", "assets", "workflows", "graphs") and request.method == "GET") or
                     (action == "graphs" and request.method == "POST") or
                     (len(parts) == 2 and parts[0] == "graphs" and request.method in ("GET", "DELETE")) or
                     (len(parts) == 3 and parts[0] == "graphs" and parts[2] in ("publish", "run") and request.method == "POST") or
                     (len(parts) == 2 and parts[0] == "graph-runs" and request.method == "GET") or
                     (len(parts) == 3 and parts[0] == "graph-runs" and parts[2] == "stop" and request.method == "POST") or
                     (len(parts) == 2 and parts[0] == "presets" and request.method in ("GET", "DELETE")) or
                     (action in ("assets", "assets/download", "jobs", "presets", "preferences") and request.method == "POST") or
                     (len(parts) == 2 and parts[0] == "jobs" and request.method in ("POST", "DELETE")) or
                     (action == "comparisons" and request.method == "DELETE") or
                     (len(parts) == 3 and parts[0] == "jobs" and parts[2] == "lines" and request.method == "GET") or
                     (len(parts) == 2 and parts[0] == "assets" and request.method == "DELETE") or
                     (len(parts) == 3 and parts[0] == "assets" and parts[2] in ("content", "thumbnail") and request.method == "GET"))
        if not permitted:
            return suite_errors.refusal(404, "Unknown image operation.")
        more = {}
        if request.method == "POST":
            try:
                more["json"] = await Front.read_json(request)
            except (ValueError, TypeError) as problem:
                return suite_errors.refusal(400, str(problem))
            if more["json"].get("temporary"):
                if "unlogged" not in person.can:
                    return suite_errors.refusal(403, "Your account may not use no-log images.")
                observation.silence()
            if action == 'assets/download':
                return await image_archive(ask, person, more['json'])
        answer = await ask(request.method, "/mirrorwall/" + action, person.key,
                           params=dict(request.query_params), **more)
        if answer.headers.get("x-suite-image-temporary") == "1":
            observation.silence()
        if answer.is_error and answer.headers.get("content-type", "").startswith("application/json"):
            return relayed(answer)
        headers = {key: value for key, value in answer.headers.items()
                   if key.lower() in ("content-type", "content-disposition", "x-suite-image-temporary")}
        headers.update({"cache-control": "no-store", "x-content-type-options": "nosniff"})
        return Response(answer.content, answer.status_code, headers=headers)

    async def inventory(request, person):
        """List image setups across nodes while retaining each copy's settings and identity."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Model management is required.")
        answer = await ask('GET', '/turnstile/models', person.key)
        if answer.is_error:
            return relayed(answer)
        value = answer.json()
        facts = value.get('nodes', {})
        value['node_cards'] = {name: (one.get('engine_cards') or {}).get('sdcpp', one.get('cards') or [])
                               for name, one in facts.items()}
        value['default_node'] = next(iter(facts), '')
        selected_node = request.query_params.get('node', '')
        video=request.url.path.startswith('/video-models')
        value['models'] = [{**copy, 'node':copy.get('machine', ''),
                            'workflow_model':one['name'], 'workflow_model_id':one.get('model_id')}
                           for one in value['models'] if one.get('engine') == 'sdcpp'
                           for copy in one.get('locations') or [one]
                           if (copy.get('sdcpp',one.get('sdcpp',{})).get('mode')=='vid_gen')==video
                           if not selected_node or copy.get('machine', '') == selected_node]
        value['cards'] = value['node_cards'].get(selected_node or value['default_node'],
                            (value.get('engine_cards') or {}).get('sdcpp', value.get('cards') or []))
        names = list(facts) or [value['default_node']]
        engines = await asyncio.gather(*(ask('GET','/turnstile/machines/'+quote(name,safe='')+'/engines',person.key) for name in names))
        value['node_engines'] = {name: answer.json() if answer.is_success else {} for name, answer in zip(names, engines)}
        value['engines'] = value['node_engines'].get(selected_node or value['default_node'], {})
        nodes = await ask("GET", "/turnstile/machines", person.key)
        value["nodes"] = nodes.json().get("machines", []) if nodes.is_success else []
        return JSONResponse(value, headers={"cache-control": "no-store"})

    async def model_save(request, person):
        """Validate the image envelope before updating the selected compute node."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Model management is required.")
        try:
            body = await Front.read_json(request)
            name, settings = body["name"], body["settings"]
            if not isinstance(name, str) or not isinstance(settings,dict) or settings.get("engine") != "sdcpp":
                raise ValueError("Choose an image model name and settings.")
            check_name(name)
            from mirrorwall.video import is_video
            if is_video(settings)!=request.url.path.startswith('/video-models'):
                raise ValueError('Use the model studio for this media kind.')
            destinations=body.get('machines')
            if destinations is not None and (not body.get('new') or not isinstance(destinations,list) or not destinations
                or len(destinations)>100 or any(not isinstance(node,str) or not node.strip() for node in destinations)):
                raise ValueError('Choose at least one destination node when adding an image model.')
            if destinations is not None:
                destinations=list(dict.fromkeys(destinations))
        except (ValueError, KeyError, TypeError) as problem:
            return suite_errors.refusal(400, str(problem))
        answer = await model_api(request, person, "POST", "/loadcoach/models/" + quote(name, safe=""),
                                 json=settings, params={"new": "1"} if body.get("new") else {},
                                 prepare_files=bool(body.get("new")), source_machine=body.get("source_machine", ""), machines=destinations)
        return relayed(answer)

    async def model_rename(request, person):
        """Give an image or video model another name on every node that holds it."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Model management is required.")
        try:
            body = await Front.read_json(request)
            name, new = body["name"], body["to"]
            if not isinstance(name, str) or not isinstance(new, str) or not name:
                raise ValueError("Send the model's name and its new name.")
            check_name(new.strip())
        except (ValueError, KeyError, TypeError) as problem:
            return suite_errors.refusal(400, str(problem))
        answer = await ask("POST", "/turnstile/models/rename", person.key, json={"name": name, "to": new.strip()})
        return relayed(answer)

    async def model_check(request, person):
        """Check new bundles across the library, or existing profiles on their selected node."""
        if "manage-models" not in person.can:
            return suite_errors.refusal(403, "Model management is required.")
        try:
            body = await Front.read_json(request)
            if not isinstance(body.get("settings"), dict):
                raise ValueError("Send the draft image settings.")
        except (ValueError, TypeError) as problem:
            return suite_errors.refusal(400, str(problem))
        if body.get('new'):
            answer = await ask('POST', '/turnstile/models/image-check', person.key,
                               json={'settings':body['settings'], 'source_machine':body.get('source_machine', '')})
        else:
            answer = await model_api(request, person, "POST", "/loadcoach/images/check", json={"settings": body["settings"]})
        return relayed(answer)

    async def civitai_api(request: Request, person: Any) -> Response:
        """`GET /api/v1/civitai`: what the Civitai page offers to filter by (`types`, `[value, label]`; `base_groups`,
        `[family, [base model, …]]`), which model `sources` Platform services offer, and whether this account may
        change image preview `settings`. Searching, files and downloads stay at `/mirrorwall-discovery`. Needs
        `manage-models`."""
        if 'manage-models' not in person.can:
            return suite_errors.refusal(403, 'Model management is required.')
        downloads, images = (platform().downloads, platform().images) if platform else (True, True)
        return JSONResponse({'types': [list(one) for one in MODEL_TYPE_CHOICES], 'base_groups': [[family, list(bases)] for family, bases in BASE_MODEL_GROUPS],
                             'sources': {'hub': downloads, 'civitai': downloads and images},
                             'settings': 'manage-settings' in person.can})

    async def discovery(request,person):
        """Search or download Civitai versions through the existing artifact authority."""
        if 'manage-models' not in person.can:
            return suite_errors.refusal(403,'Model management is required.')
        if request.method=='POST':
            try:
                body=await Front.read_json(request)
                if not str(body.get('repository','')).startswith('civitai/'):
                    raise ValueError('Choose a Civitai version.')
            except ValueError as problem:
                return suite_errors.refusal(400,str(problem))
            answer=await ask('POST','/turnstile/artifacts/downloads',person.key,json=body)
        else:
            preferences=await ask('GET','/mirrorwall/preferences',person.key)
            adult=preferences.is_success and preferences.json().get('adult_previews',False)
            repository=request.query_params.get('repository','')
            if repository and not repository.startswith('civitai/'):
                return suite_errors.refusal(400,'Choose a Civitai version.')
            answer=await ask('GET','/turnstile/artifacts/hub',person.key,
                             params={'repository':repository,'search':request.query_params.get('q',''),
                                     'source':'civitai','adult':str(bool(adult)).lower(),
                                     **{key:request.query_params[key] for key in ('paged','cursor','kind','base') if key in request.query_params}})
        return relayed(answer)

    model_pages = ([Route('/models/video', for_people(web_page)), Route('/models/images', for_people(web_page)),
                    Route('/models/images/workflows', for_people(web_page)), Route('/api/v1/media-models', for_api(media_api)),
                    Route('/civitai', for_people(web_page)), Route('/api/v1/civitai', for_api(civitai_api))]
                   if for_api is not None and web_page is not None else [])  # the React console serves the model pages
    return [*model_pages, Route('/chat/video',for_people(videos)),
            Route('/video-api',for_people(video_proxy)),
            Route('/video-api/{action:path}',for_people(video_proxy),methods=['GET','POST','DELETE']),
            Route('/video-models',for_people(inventory)),Route('/video-models',for_people(model_save),methods=['POST']),
            Route('/video-models/check',for_people(model_check),methods=['POST']),
            Route('/video-models/rename',for_people(model_rename),methods=['POST']),
            Route("/chat/images", for_people(studio)),
            Route("/models/images/samplers", for_people(samplers)),
            Route("/models/image-workflows", for_people(graphs)),
            Route("/mirrorwall-models", for_people(inventory)),
            Route("/mirrorwall-models", for_people(model_save), methods=["POST"]),
            Route("/mirrorwall-models/check", for_people(model_check), methods=["POST"]),
            Route("/mirrorwall-models/rename", for_people(model_rename), methods=["POST"]),
            Route('/mirrorwall-discovery',for_people(discovery),methods=['GET','POST']),
            Route("/mirrorwall-api/{action:path}", for_people(proxy), methods=["GET", "POST", "DELETE"])]
