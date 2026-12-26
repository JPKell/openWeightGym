"""Collection forms, private source links, offline metadata and real browser uploads."""
import base64
from pathlib import Path

import pytest

from test_collections import EMBED
from test_weightroom import desk,sign_in
from loadcoach.log import public_number


def seed(browser,users):
    service=browser.app.state.conversations.state.knowledge
    def populate():
        owner=users.identity('jordan')
        number=service.store.create(owner,'Cedar sources','normal',EMBED)
        raw=b'The Cedar budget is 47.\n<script>untrusted source</script>'
        doc=service.store.add(owner,number,'notes.txt','text/plain',base64.b64encode(raw).decode(),'digest')
        token=service.store.begin(owner,number,doc)
        assert service.store.finish(owner,number,doc,token,1,[dict(page=0,line=1,text=raw.decode(),vector=[1.,0.])])
        return number,doc,service.store.chunks(owner,number)[0]['id']
    return browser.portal.call(populate)


def test_collection_forms_source_links_identity_and_offline_front_reads(desk):
    browser,switch,users=desk
    number,doc,chunk=seed(browser,users);path='/collections/'+number;api=f'/api/v1/collections/{number}'
    sign_in(browser,'jordan')
    assert browser.get(path).status_code==200 and browser.get(path+'/sources/'+chunk).status_code==200  # the React pages
    shown=browser.get(api).json()
    assert shown['collection']['title']=='Cedar sources' and [d['name'] for d in shown['collection']['documents']]==['notes.txt']
    assert shown['content_limits']['documents_per_collection']>0
    listing=browser.get('/api/v1/collections').json()
    assert [c['title'] for c in listing['collections']]==['Cedar sources'] and listing['limit']==5 and listing['levels'][0]=='normal'
    source=browser.get(f'/api/v1/collections/{number}/sources/{chunk}').json()
    assert source['source']['text'].endswith('<script>untrusted source</script>') and 'vector' not in source['source']  # React writes it as text
    downloaded=browser.get(path+'/documents/'+doc+'/download')
    assert downloaded.status_code==200 and downloaded.headers['content-disposition']=='attachment'
    bad=browser.post(api,json={'do':'query','question':'Cedar','minimum':'NaN'})
    assert bad.status_code==400 and bad.json()['error']['message']=='Enter a numeric minimum similarity.'
    upload=browser.post(api,json={'do':'upload','name':'extra.txt','data':base64.b64encode(b'extra source').decode()})
    assert upload.status_code==200 and 'extra.txt' in {d['name'] for d in browser.get(api).json()['collection']['documents']}
    assert browser.post(api,json={'do':'rebuild','model':'embed'}).status_code==400
    assert browser.post(api,json={'do':'unknown'}).status_code==400
    assert browser.post('/api/v1/collections',json={'do':'upload'}).status_code==400  # only create has no collection
    switch.off=True
    offline=browser.get(api)
    assert offline.status_code==200 and offline.json()['collection']['documents']  # sources stay readable on the control node
    switch.off=False
    sign_in(browser,'pat')
    assert browser.get(path).status_code==404 and browser.get(path+'/sources/'+chunk).status_code==404
    assert browser.get(api).status_code==404 and browser.get(api+'/sources/'+chunk).status_code==404
    assert browser.post(api,json={'do':'delete_collection'}).status_code==404
    sign_in(browser,'jordan')
    assert browser.post('/api/v1/users/jordan',json={'do':'rename','name':'renamed-owner'}).status_code==200
    assert browser.get(api).status_code==200


def test_a_collection_limit_override_is_the_one_shown(desk,monkeypatch):
    """The inventory counts against the live collections limit, not a fixed five."""
    from loadcoach.content_limits import ContentLimits
    browser,_,users=desk
    seed(browser,users)
    sign_in(browser,'jordan')
    resolve=ContentLimits.for_user
    monkeypatch.setattr(ContentLimits,'for_user',lambda self,user=None:{**resolve(self,user),'collections_per_account':7})
    assert browser.get('/api/v1/collections').json()['limit']==7


def test_collection_failure_links_to_exact_request_and_scoped_events(desk):
    browser,switch,users=desk
    number,doc,_=seed(browser,users)
    service=browser.app.state.conversations.state.knowledge
    owner=users.identity('jordan')
    message='Inference was refused (HTTP 409): model changed <script>bad</script>'
    log=switch.front.state.log
    def record():
        entry=log.add('request','asked','jordan',model='embed',trace='collection-'+number)
        request=str(public_number(None,entry))
        log.add('request','refused','jordan',model='embed',trace='collection-'+number,
                of=int(request),status=409,why=message)
        return request
    request=browser.portal.call(record)
    browser.portal.call(lambda:service.store.stop(owner,number,doc,message,diagnostics={'request':request}))
    sign_in(browser,'jordan')
    shown=browser.get('/api/v1/collections/'+number).json()['collection']['documents'][0]
    assert shown['diagnostics']=={'request':request} and shown['status']==message  # React links /requests/N and writes the text as text
    assert browser.get('/requests/'+request).status_code==200  # the React console's page
    request_page=browser.get('/api/v1/requests/'+request)
    assert request_page.status_code==200 and 'HTTP 409' in request_page.text, request_page.text
    events=browser.get('/api/v1/log?trace=collection-'+number)
    assert events.status_code==200 and 'HTTP 409' in events.text
    assert f'/requests/{request}' in {event['record_url'] for event in events.json()['events']}


def test_a_stopped_source_is_shown_apart_from_a_failed_one(desk):
    """A requested stop reads as Stopped, in a neutral badge; a real failure keeps its orange Failed badge."""
    browser,_,users=desk
    number,doc,_=seed(browser,users)
    service=browser.app.state.conversations.state.knowledge
    owner=users.identity('jordan')
    other=browser.portal.call(lambda:service.store.add(owner,number,'other.txt','text/plain',base64.b64encode(b'other').decode(),'digest2'))
    browser.portal.call(lambda:service.store.stop(owner,number,doc,'Indexing cancelled at your request. Select Index / retry to index it.',state='stopped'))
    browser.portal.call(lambda:service.store.stop(owner,number,other,'Inference was refused (HTTP 409): model changed'))
    sign_in(browser,'jordan')
    documents={d['name']:d for d in browser.get('/api/v1/collections/'+number).json()['collection']['documents']}
    assert documents['notes.txt']['state']=='stopped' and 'at your request' in documents['notes.txt']['status']
    assert documents['other.txt']['state']=='failed'  # the page badges Stopped neutral and Failed as a warning (web/src/pages/collections.test.tsx)
    listing=browser.get('/api/v1/collections').json()  # a stopped source needs indexing; only the failure needs attention
    assert listing['collections'][0]['state_label']=='Needs attention' and listing['attention']==1


def test_collection_upload_and_source_pages_in_chromium(desk):
    from playwright.sync_api import sync_playwright,expect
    server,_,users=desk
    number,doc,chunk=seed(server,users);sign_in(server,'jordan')
    folder=Path('data/m105-verification');folder.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as engine:
        browser=engine.chromium.launch(headless=True)
        context=browser.new_context()
        # This layout test serves finite responses; do not route the live telemetry SSE.
        context.add_init_script('window.EventSource = class { close() {} };')
        page=context.new_page();errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        from front_helpers import serve_browser_request
        context.route('http://knowledge.test/**',lambda route:serve_browser_request(server,'http://knowledge.test',route))
        for width in (1440,390,320):
            page.set_viewport_size({'width':width,'height':1000})
            page.goto('http://knowledge.test/collections/'+number)
            expect(page.get_by_role('heading',name='Cedar sources')).to_be_visible()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.screenshot(path=str(folder/f'collections-{width}.png'),full_page=True)
            page.goto('http://knowledge.test/collections/'+number+'/sources/'+chunk)
            expect(page.get_by_text('<script>untrusted source</script>',exact=False)).to_be_visible()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.goto('http://knowledge.test/collections/'+number)
        page.locator('#collection-file').set_input_files({'name':'browser.txt','mimeType':'text/plain','buffer':b'Browser source text.'})
        expect(page.get_by_role('button',name='Upload source')).to_be_enabled()
        page.get_by_role('button',name='Upload source').click()
        expect(page.get_by_role('link',name='browser.txt',exact=True)).to_be_visible()
        assert not errors
        browser.close()
