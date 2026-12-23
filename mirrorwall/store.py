"""Private control-node-owned image files and metadata, using the existing accounts store.

The batch executor remains openWeightGym's existing control node executor; this store binds its
image jobs to immutable account IDs and keeps binary renders out of the database.
"""
import hashlib
import base64
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import time
from contextlib import nullcontext

from db import migrate
from db.migrations import uuid7_at
from loadcoach import suite_events
from mirrorwall.schema import MIRRORWALL

ASSET_ID=re.compile(r"image_[a-f0-9]{32}")
GRAPH_ID=re.compile(r"graph_[a-f0-9]{24}")
from loadcoach.content_limits import value as limit_value

MAX_BYTES=20*2**20
MAX_PIXELS=limit_value(None, "image_max_megapixels")*2**20


class Store:
    """Image history/assets scoped to stable owner IDs; ephemeral assets never touch disk/SQL."""
    def __init__(self,connection,root):
        """Initialize private image state without loading model weights."""
        self.db=connection
        migrate(connection.database,connection,"mirrorwall.front",MIRRORWALL)
        suite_events.prepare(connection.database,connection)
        self.root=Path(root)/"mirrorwall-assets"
        self.root.mkdir(parents=True,exist_ok=True,mode=0o700)
        self.temporary={}

    def path(self,identifier,thumbnail=False):
        """Map generated IDs only to private files; caller filenames never become paths."""
        if not isinstance(identifier,str) or not ASSET_ID.fullmatch(identifier):
            raise ValueError("Invalid image asset ID.")
        return self.root/"assets"/identifier[6:8]/(identifier+(".thumb.png" if thumbnail else ".image"))

    @staticmethod
    def decoded(content,output=False,limits=None):
        """Validate size/format and generate an orientation-correct bounded PNG thumbnail."""
        from PIL import Image,ImageOps
        maximum=128*2**20 if output else MAX_BYTES
        if not isinstance(content,bytes) or not content or len(content)>maximum:
            raise ValueError("Image exceeds its upload/output byte limit.")
        try:
            opened=Image.open(io.BytesIO(content))
        except (OSError,SyntaxError) as problem:  # PIL's own text names a Python object (QA-085)
            raise ValueError("This file could not be read as an image. Choose a PNG, JPEG or WebP image.") from problem
        with opened as source:
            if source.format not in ("PNG","JPEG","WEBP") or source.width*source.height>limit_value(limits, "image_max_megapixels")*2**20:
                raise ValueError(f"Use a PNG, JPEG or WebP image up to {limit_value(limits, 'image_max_megapixels')} Mi pixels.")
            source.load()
            image=ImageOps.exif_transpose(source).convert("RGBA")
            width,height=image.size
            image.thumbnail((384,384),Image.Resampling.LANCZOS)
            output=io.BytesIO()
            image.save(output,format="PNG")
            return width,height,output.getvalue()

    def expire(self):
        """Bound temporary no-log assets by age and aggregate memory."""
        now=time.monotonic()
        for key in [key for key,value in self.temporary.items() if value["until"]<now]:
            self.temporary.pop(key)

    def save(self,owner,content,*,kind="reference",filename="image.png",metadata=None,temporary=False,job=None,limits=None,context=None):
        """Atomically retain one validated asset, or hold it only in bounded temporary memory."""
        if not owner or kind not in ("reference","output","mask","video"):
            raise ValueError("Invalid image owner/kind.")
        metadata=dict(metadata or {})
        if kind=='video':
            if not isinstance(content,bytes) or not content.startswith(b'\x1aE\xdf\xa3') or len(content)>limit_value(limits,'video_output_max_mib')*2**20:
                raise ValueError('Video exceeds its output limit or is not WebM.')
            width,height=metadata.get('width'),metadata.get('height')
            if any(type(value) is not int or not 256<=value<=1280 for value in (width,height)):
                raise ValueError('Invalid video dimensions.')
            seconds=metadata.get('seconds')
            from mirrorwall.video import number
            number(seconds,'Video duration',.01,limit_value(limits,'video_max_seconds'))
            poster=metadata.pop('poster_b64',None)
            thumb=self.decoded(base64.b64decode(poster,validate=True),limits=limits)[2] if poster else b''
            metadata['poster_available']=bool(thumb)
        else:
            width,height,thumb=self.decoded(content,kind=='output',limits)
        identifier="image_"+secrets.token_hex(16)
        filename=Path(str(filename).replace("\\","/")).name[:160] or "image.png"
        record={"id":identifier,"kind":kind,"filename":filename,"sha256":hashlib.sha256(content).hexdigest(),
                "width":width,"height":height,"bytes":len(content),"created":time.time(),"metadata":metadata or {},"temporary":temporary}
        quota = limit_value(limits, 'video_quota_gib') * 2**30 if kind == 'video' else 0
        if temporary:
            self.expire()
            if quota:
                used=self.db.execute("SELECT COALESCE(SUM(bytes),0) FROM mirrorwall_assets WHERE owner_id=? AND kind='video'",(owner,)).fetchone()[0]
                used+=sum(row['record']['bytes'] for row in self.temporary.values() if row['owner']==owner and row['record']['kind']=='video')
                if used + len(content) > quota:
                    raise ValueError('Your video quota is full. Delete clips or ask an administrator to raise your quota.')
            if sum(len(row["content"])+len(row["thumbnail"]) for row in self.temporary.values())+len(content)+len(thumb)>256*2**20:
                raise ValueError("Temporary image memory is full; remove temporary images and retry.")
            self.temporary[identifier]={"owner":owner,"record":record,"content":content,"thumbnail":thumb,"until":time.monotonic()+3600}
            return record
        path=self.path(identifier)
        path.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        if shutil.disk_usage(self.root).free<len(content)+len(thumb)+2**30:
            raise ValueError("Control node image storage needs at least 1 GiB free headroom.")
        made=[]
        try:
            for destination,data in ((path,content),(self.path(identifier,True),thumb)):
                with destination.open("xb") as stream:
                    os.chmod(destination,0o600)
                    made.append(destination)
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
            with self.db:
                if quota:
                    if self.db.engine=='postgresql':
                        self.db.execute('SELECT pg_advisory_xact_lock(?)',(int.from_bytes(hashlib.sha256(('video-quota:'+owner).encode()).digest()[:8],signed=True),))
                    else:
                        self.db.execute("UPDATE mirrorwall_assets SET created=created WHERE owner_id=? AND kind='video'",(owner,))
                    used=self.db.execute("SELECT COALESCE(SUM(bytes),0) FROM mirrorwall_assets WHERE owner_id=? AND kind='video'",(owner,)).fetchone()[0]
                    used+=sum(row['record']['bytes'] for row in self.temporary.values() if row['owner']==owner and row['record']['kind']=='video')
                    if used + len(content) > quota:
                        raise ValueError('Your video quota is full. Delete clips or ask an administrator to raise your quota.')
                context = context or {}
                self.db.execute("INSERT INTO mirrorwall_assets (id,owner_id,kind,filename,sha256,width,height,bytes,created,metadata,"
                                "application,application_declared,project,conversation,operation) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                                (identifier,owner,kind,filename,record["sha256"],width,height,len(content),record["created"],json.dumps(metadata),
                                 context.get('application'), int(bool(context.get('application_declared'))),
                                 context.get('project'), context.get('conversation'), context.get('operation')))
                suite_id=uuid7_at(record["created"])
                self.db.execute("UPDATE mirrorwall_assets SET suite_id=? WHERE id=?",(suite_id,identifier))
                summary=suite_events.asset_summary(identifier,kind,filename)
                if summary:
                    suite_events.emit(self.db,"asset.created",suite_id,owner,"s2",summary)
                if job:
                    self.db.execute("INSERT INTO mirrorwall_job_assets VALUES (?,?,?)",(job,identifier,"output"))
        except BaseException:
            for destination in made:
                destination.unlink(missing_ok=True)
            raise
        return record

    def asset(self,owner,identifier):
        """Read only the caller's asset; absent/foreign IDs have the same result."""
        self.expire()
        temporary=self.temporary.get(identifier)
        if temporary:
            return dict(temporary["record"]) if temporary["owner"]==owner else None
        row=self.db.execute("SELECT kind,filename,sha256,width,height,bytes,created,metadata FROM mirrorwall_assets WHERE id=? AND owner_id=?",(identifier,owner)).fetchone()
        return {"id":identifier,**dict(zip(("kind","filename","sha256","width","height","bytes","created"),row[:7])),"metadata":json.loads(row[7]),"temporary":False} if row else None

    def content(self,owner,identifier,thumbnail=False):
        """Authorize before reading either the original or its thumbnail derivative."""
        record=self.asset(owner,identifier)
        if not record:
            return None
        if record["temporary"]:
            return self.temporary[identifier]["thumbnail" if thumbnail else "content"]
        path=self.path(identifier,thumbnail)
        return path.read_bytes() if path.is_file() else None

    def poster(self,owner,identifier,content):
        """Attach only a decoded image derivative to the caller's video, including memory-only runs."""
        record=self.asset(owner,identifier)
        if not record or record['kind']!='video':
            raise ValueError('There is no such video of yours.')
        thumbnail=self.decoded(content)[2]
        if record['temporary']:
            row=self.temporary[identifier]
            row['thumbnail']=thumbnail;row['record']['metadata']['poster_available']=True
            return
        path=self.path(identifier,True)
        temporary=path.with_name(path.name+'.'+secrets.token_hex(8)+'.part')
        try:
            with temporary.open('xb') as stream:
                os.chmod(temporary,0o600);stream.write(thumbnail);stream.flush();os.fsync(stream.fileno())
            temporary.replace(path)
            with self.db:
                metadata={**record['metadata'],'poster_available':True}
                self.db.execute('UPDATE mirrorwall_assets SET metadata=? WHERE id=? AND owner_id=?',(json.dumps(metadata),identifier,owner))
        finally:
            temporary.unlink(missing_ok=True)

    def listing(self,owner,*,kind=None,limit=100,before=None,job=None):
        """Return bounded private gallery metadata without loading full image bytes."""
        limit=max(1,min(int(limit),200))
        query="SELECT a.id FROM mirrorwall_assets a WHERE a.owner_id=?"
        values=[owner]
        if kind:
            query+=" AND a.kind=?"
            values.append(kind)
        if before is not None:
            query+=" AND a.created<?"
            values.append(float(before))
        if job:
            query+=" AND EXISTS (SELECT 1 FROM mirrorwall_job_assets j WHERE j.asset=a.id AND j.job=?)"
            values.append(job)
        query+=" ORDER BY a.created DESC LIMIT ?"
        values.append(limit)
        records=[self.asset(owner,identifier) for identifier, in self.db.execute(query,tuple(values)).fetchall()]
        if before is None:
            self.expire()
            records=[row["record"] for row in self.temporary.values() if row["owner"]==owner and (not kind or row["record"]["kind"]==kind) and (not job or row["record"]["metadata"].get("job")==job)]+records
        return sorted(records,key=lambda record:record["created"],reverse=True)[:limit]

    def delete(self,owner,identifier):
        """Delete a private asset only when no active image batch still references it."""
        record=self.asset(owner,identifier)
        if not record:
            return False
        if record["temporary"]:
            self.temporary.pop(identifier)
            return True
        active=self.db.execute("SELECT 1 FROM mirrorwall_job_assets j JOIN batches b ON b.id=j.job WHERE j.asset=? AND b.status IN ('validating','in_progress','finalizing','paused','cancelling') LIMIT 1",(identifier,)).fetchone()
        if active:
            raise ValueError("This image is used by an unfinished job; stop or finish that job first.")
        with self.db:
            row=self.db.execute("SELECT suite_id FROM mirrorwall_assets WHERE id=? AND owner_id=?",(identifier,owner)).fetchone()
            self.db.execute("DELETE FROM mirrorwall_job_assets WHERE asset=?",(identifier,))
            self.db.execute("DELETE FROM mirrorwall_assets WHERE id=? AND owner_id=?",(identifier,owner))
            if row and suite_events.asset_summary(identifier,record["kind"],record["filename"]):
                suite_events.emit(self.db,"asset.deleted",row[0],owner,"s2",{"owg_id":identifier})
        self.path(identifier).unlink(missing_ok=True)
        self.path(identifier,True).unlink(missing_ok=True)
        return True

    def delete_job(self,owner,identifier):
        """Delete one finished job of the owner's and the images it made; its saved references stay in the library.
        The batch executor's own record (Batches, Event log) is kept."""
        if self.owner(identifier)!=owner:
            return False
        active=self.db.execute("SELECT 1 FROM batches WHERE id=? AND status IN ('validating','in_progress','finalizing','paused','cancelling')",(identifier,)).fetchone()
        if active:
            raise ValueError('This job is still running; stop it before deleting it.')
        for asset, in self.db.execute("SELECT asset FROM mirrorwall_job_assets WHERE job=? AND role='output'",(identifier,)).fetchall():
            self.delete(owner,asset)
        with self.db:
            self.db.execute('DELETE FROM mirrorwall_job_assets WHERE job=?',(identifier,))
            self.db.execute('DELETE FROM mirrorwall_jobs WHERE id=? AND owner_id=?',(identifier,owner))
        return True

    def comparison_jobs(self,owner):
        """Every job of the owner's that is a sampler comparison (a sampler or scheduler sweep)."""
        rows=self.db.execute('SELECT id,payload FROM mirrorwall_jobs WHERE owner_id=?',(owner,)).fetchall()
        return [identifier for identifier,payload in rows if {'sampler','scheduler'}&set((json.loads(payload).get('sweep') or {}))]

    def bind_job(self,identifier,owner,model_id,model_name,payload,references=(),*,app_context=None,connection=None):
        """Bind the existing durable batch to stable account/model identities."""
        for asset in references:
            if not self.asset(owner,asset):
                raise ValueError("There is no such reference image of yours.")
        with nullcontext(connection) if connection is not None else self.db as db:
            db.execute("INSERT INTO mirrorwall_jobs (id,owner_id,model_id,model_name,payload,created,app_context) VALUES (?,?,?,?,?,?,?)",
                       (identifier,owner,model_id or "",model_name,json.dumps(payload),time.time(),
                        json.dumps(app_context) if app_context is not None else None))
            for asset in set(references):
                db.execute("INSERT INTO mirrorwall_job_assets VALUES (?,?,?)",(identifier,asset,"reference"))

    def owner(self,identifier):
        """Resolve stable ownership independently of mutable account names."""
        row=self.db.execute("SELECT owner_id FROM mirrorwall_jobs WHERE id=?",(identifier,)).fetchone()
        return row[0] if row else None

    def job(self,owner,identifier):
        """Read one owned job directly, including records older than the gallery window."""
        row=self.db.execute('SELECT id,model_id,model_name,payload,created FROM mirrorwall_jobs WHERE id=? AND owner_id=? AND deleted=0',
                            (identifier,owner)).fetchone()
        return {'id':row[0],'model_id':row[1],'model':row[2],'settings':json.loads(row[3]),'created':row[4]} if row else None

    def bind_upload(self,identifier,owner):
        """Bind new batch input files to stable identities before exposing their bytes."""
        with self.db:
            self.db.execute('INSERT INTO mirrorwall_uploads VALUES (?,?)',(identifier,owner))

    def visible(self,owner,row):
        """Protect image batches and their files across account renames/recreation."""
        owners=self.db.execute('SELECT owner_id FROM mirrorwall_jobs WHERE id=? UNION '
            'SELECT j.owner_id FROM mirrorwall_jobs j JOIN batches b ON b.id=j.id WHERE ? IN (b.input_file,b.output_file,b.error_file) UNION '
            'SELECT owner_id FROM mirrorwall_uploads WHERE file_id=?',(row['id'],row['id'],row['id'])).fetchall()
        if owners:
            return all(identifier==owner for identifier, in owners)
        return not row.get('endpoint','').startswith(('/v1/images/','/v1/videos/'))

    def jobs(self,owner,limit=40):
        """Return image batch IDs and saved settings for the signed-in owner."""
        rows=self.db.execute("SELECT id,model_id,model_name,payload,created FROM mirrorwall_jobs WHERE owner_id=? AND deleted=0 ORDER BY created DESC LIMIT ?",(owner,min(100,max(1,int(limit))))).fetchall()
        return [{"id":r[0],"model_id":r[1],"model":r[2],"settings":json.loads(r[3]),"created":r[4]} for r in rows]

    def video_jobs(self,owner,limit=21,*,after=None,ascending=False):
        """Page complete video history using portable SQL and stable creation/ID cursors."""
        result=[]
        direction='ASC' if ascending else 'DESC'
        compare='>' if ascending else '<'
        cursor=after
        while len(result)<limit:
            condition=' AND (created'+compare+'? OR (created=? AND id'+compare+'?))' if cursor else ''
            values=[owner,*( (cursor[0],cursor[0],cursor[1]) if cursor else () ),100]
            rows=self.db.execute('SELECT id,payload,created FROM mirrorwall_jobs WHERE owner_id=? AND deleted=0'+condition+' ORDER BY created '+direction+', id '+direction+' LIMIT ?',tuple(values)).fetchall()
            if not rows:
                break
            for identifier,payload,created in rows:
                cursor=(created,identifier)
                if json.loads(payload).get('kind')=='video':
                    result.append({'id':identifier,'created':created})
                    if len(result)==limit:
                        break
            if len(rows)<100:
                break
        return result

    def prune_videos(self,owner,days):
        """Apply the current owner's retention policy while protecting active batch references."""
        if days<=0:
            return
        rows=self.db.execute("SELECT id FROM mirrorwall_assets WHERE owner_id=? AND kind='video' AND created<?",
                             (owner,time.time()-days*86400)).fetchall()
        for identifier, in rows:
            try:
                self.delete(owner,identifier)
            except ValueError:
                pass

    def preferences(self,owner,settings=None):
        """Persist only validated non-secret display preferences."""
        if settings is not None:
            if settings.keys()-{"adult_previews"} or type(settings.get("adult_previews",False)) is not bool:
                raise ValueError("Invalid image preferences.")
            with self.db:
                self.db.execute("INSERT INTO mirrorwall_preferences VALUES (?,?) ON CONFLICT(owner_id) DO UPDATE SET settings=excluded.settings",(owner,json.dumps(settings)))
        row=self.db.execute("SELECT settings FROM mirrorwall_preferences WHERE owner_id=?",(owner,)).fetchone()
        return json.loads(row[0]) if row else {"adult_previews":False}

    def presets(self,owner):
        """List private and published workflow presets as separate versioned records."""
        rows=self.db.execute("SELECT id,owner_id,name,version,model_id,model_name,settings,updated FROM mirrorwall_presets WHERE owner_id IN (?, '*') ORDER BY name",(owner,)).fetchall()
        return [{"id":r[0],"published":r[1]=="*","name":r[2],"version":r[3],"model_id":r[4],"model":r[5],"settings":json.loads(r[6]),"updated":r[7]} for r in rows]

    def preset_history(self,owner,identifier):
        """Read revisions only through a currently visible private/shared workflow."""
        if not self.db.execute("SELECT 1 FROM mirrorwall_presets WHERE id=? AND owner_id IN (?, '*')",(identifier,owner)).fetchone():
            return None
        return [{"version":r[0],"name":r[1],"model_id":r[2],"model":r[3],"settings":json.loads(r[4]),"updated":r[5]}
                for r in self.db.execute("SELECT version,name,model_id,model_name,settings,updated FROM mirrorwall_preset_versions WHERE id=? ORDER BY version DESC",(identifier,))]

    def remove_preset(self, owner, identifier, version):
        """Delete an owned workflow and its revisions only at the reviewed version."""
        with self.db:
            removed = self.db.execute('DELETE FROM mirrorwall_presets WHERE id=? AND owner_id=? AND version=?',
                                      (identifier, owner, version))
            if removed.rowcount != 1:
                return False
            self.db.execute('DELETE FROM mirrorwall_preset_versions WHERE id=?', (identifier,))
        return True

    def save_preset(self,owner,name,model_name,model_id,settings,identifier=None,expected_version=None):
        """Create/update a preset while incrementing its version and preserving ownership."""
        if not isinstance(name,str) or not 1<=len(name.strip())<=100:
            raise ValueError("Preset name must contain 1–100 characters.")
        if identifier is not None and (not isinstance(identifier,str) or not re.fullmatch(r'workflow_[a-f0-9]{24}',identifier)):
            raise ValueError('Invalid workflow ID.')
        identifier=identifier or "workflow_"+secrets.token_hex(12)
        existing=self.db.execute("SELECT owner_id,version,model_id FROM mirrorwall_presets WHERE id=?",(identifier,)).fetchone()
        if existing and existing[0]!=owner:
            raise ValueError("There is no such workflow of yours.")
        if expected_version is not None and (type(expected_version) is not int or not existing or expected_version!=existing[1]):
            raise ValueError("This workflow changed elsewhere. Reload its latest version or save a copy.")
        if existing and existing[2] and existing[2]!=model_id:
            raise ValueError("This workflow belongs to another model identity. Save a copy for this model.")
        version=existing[1]+1 if existing else 1
        updated=time.time()
        with self.db:
            if existing:
                changed=self.db.execute("UPDATE mirrorwall_presets SET name=?,version=?,model_id=?,model_name=?,settings=?,updated=? WHERE id=? AND owner_id=? AND version=?",
                    (name.strip(),version,model_id or "",model_name,json.dumps(settings),updated,identifier,owner,existing[1]))
                if changed.rowcount!=1:
                    raise ValueError("This workflow changed elsewhere. Reload its latest version or save a copy.")
            else:
                self.db.execute("INSERT INTO mirrorwall_presets VALUES (?,?,?,?,?,?,?,?)",
                                (identifier,owner,name.strip(),version,model_id or "",model_name,json.dumps(settings),updated))
            self.db.execute("INSERT INTO mirrorwall_preset_versions VALUES (?,?,?,?,?,?,?)",
                            (identifier,version,name.strip(),model_id or "",model_name,json.dumps(settings),updated))
        return next(row for row in self.presets(owner) if row["id"]==identifier)

    # Advanced workflow graphs: team documents managed with `manage-workflows`. Each save is a
    # new immutable version; one version at a time is published, and published versions stay
    # callable when pinned as workflow:<api name>@<version>.
    def graphs(self):
        """List every workflow graph with its latest document and published version (0 when unpublished)."""
        rows=self.db.execute("SELECT id,slug,name,version,published,author,document,updated FROM mirrorwall_graphs ORDER BY name").fetchall()
        return [self._graph(row) for row in rows]

    @staticmethod
    def _graph(row):
        """A saved workflow version row as a dictionary with its parsed document."""
        return {'id':row[0],'api_name':row[1],'name':row[2],'version':row[3],'published':row[4],'author':row[5],
                'document':json.loads(row[6]),'updated':row[7]}

    def graph(self,identifier):
        """One graph's current record, or None."""
        if not isinstance(identifier,str) or not GRAPH_ID.fullmatch(identifier):
            return None
        row=self.db.execute("SELECT id,slug,name,version,published,author,document,updated FROM mirrorwall_graphs WHERE id=?",(identifier,)).fetchone()
        return self._graph(row) if row else None

    def graph_versions(self,identifier):
        """Every saved version, newest first, with when it was first published."""
        return [{'version':r[0],'name':r[1],'api_name':r[2],'author':r[3],'document':json.loads(r[4]),'updated':r[5],'published':r[6]}
                for r in self.db.execute("SELECT version,name,slug,author,document,updated,published FROM mirrorwall_graph_versions WHERE id=? ORDER BY version DESC",(identifier,))]

    def save_graph(self,author,document,identifier=None,expected_version=None):
        """Save a checked document as the graph's next version; the latest version must be the one edited."""
        if identifier is not None and (not isinstance(identifier,str) or not GRAPH_ID.fullmatch(identifier)):
            raise ValueError('Invalid workflow ID.')
        identifier=identifier or 'graph_'+secrets.token_hex(12)
        name,api_name=document['name'],document['api_name']
        updated=time.time()
        with self.db:
            existing=self.db.execute("SELECT version FROM mirrorwall_graphs WHERE id=?",(identifier,)).fetchone()
            if existing is None and expected_version is not None:
                raise ValueError('There is no such workflow.')
            if existing and (type(expected_version) is not int or expected_version!=existing[0]):
                raise ValueError('This workflow changed elsewhere. Reload its latest version or save a copy.')
            clash=self.db.execute("SELECT name FROM mirrorwall_graphs WHERE slug=? AND id<>?",(api_name,identifier)).fetchone()
            if clash:
                raise ValueError(f'The workflow “{clash[0]}” already uses the API name {api_name}.')
            version=existing[0]+1 if existing else 1
            encoded=json.dumps(document,separators=(',',':'))
            if existing:
                changed=self.db.execute("UPDATE mirrorwall_graphs SET slug=?,name=?,version=?,author=?,document=?,updated=? WHERE id=? AND version=?",
                                        (api_name,name,version,author,encoded,updated,identifier,existing[0]))
                if changed.rowcount!=1:
                    raise ValueError('This workflow changed elsewhere. Reload its latest version or save a copy.')
            else:
                self.db.execute("INSERT INTO mirrorwall_graphs VALUES (?,?,?,?,?,?,?,?)",(identifier,api_name,name,version,0,author,encoded,updated))
            self.db.execute("INSERT INTO mirrorwall_graph_versions VALUES (?,?,?,?,?,?,?,?)",(identifier,version,name,api_name,author,encoded,updated,None))
        return self.graph(identifier)

    def model_renamed(self,old,new,author):
        """An image model was renamed: each workflow whose latest version uses it gets a new version that
        names it by its new name, published when the latest version was the published one, and presets
        that name it follow. Earlier versions keep the name they were saved with. Gives the workflows."""
        followed=[]
        for row in self.graphs():
            document=row['document']
            if old not in {node['values'].get('model') for node in document['nodes'] if node['type']=='model'}:
                continue
            for node in document['nodes']:
                if node['type']=='model' and node['values'].get('model')==old:
                    node['values']['model']=new
            saved=self.save_graph(author,document,row['id'],row['version'])
            if row['published'] and row['published']==row['version']:
                self.publish_graph(row['id'],saved['version'],saved['version'])
            followed.append(row['name'])
        with self.db:
            self.db.execute("UPDATE mirrorwall_presets SET model_name=? WHERE model_name=?",(new,old))
        return followed

    def publish_graph(self,identifier,version,expected_version):
        """Publish one saved version (callers then run it), or unpublish with version 0."""
        with self.db:
            current=self.db.execute("SELECT version FROM mirrorwall_graphs WHERE id=?",(identifier,)).fetchone()
            if not current:
                raise ValueError('There is no such workflow.')
            if expected_version!=current[0]:
                raise ValueError('This workflow changed elsewhere. Reload its latest version first.')
            if version:
                changed=self.db.execute("UPDATE mirrorwall_graph_versions SET published=COALESCE(published,?) WHERE id=? AND version=?",
                                        (time.time(),identifier,version))
                if changed.rowcount!=1:
                    raise ValueError('There is no such version of this workflow.')
            self.db.execute("UPDATE mirrorwall_graphs SET published=? WHERE id=?",(version,identifier))
        return self.graph(identifier)

    def remove_graph(self,identifier,version):
        """Delete a graph and its versions only at the reviewed latest version; outputs and jobs stay."""
        with self.db:
            removed=self.db.execute('DELETE FROM mirrorwall_graphs WHERE id=? AND version=?',(identifier,version))
            if removed.rowcount!=1:
                return False
            self.db.execute('DELETE FROM mirrorwall_graph_versions WHERE id=?',(identifier,))
        return True

    def runnable_graph(self,api_name,version=None):
        """The published document callers run: the current published version, or a pinned once-published version."""
        row=self.db.execute("SELECT id,published FROM mirrorwall_graphs WHERE slug=?",(api_name,)).fetchone()
        if not row or not row[1]:
            return None
        found=self.db.execute("SELECT version,document FROM mirrorwall_graph_versions WHERE id=? AND version=? AND published IS NOT NULL",
                              (row[0],version or row[1])).fetchone()
        return {'id':row[0],'api_name':api_name,'version':found[0],'document':json.loads(found[1])} if found else None
