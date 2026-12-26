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
    number,doc,chunk=seed(browser,users);path='/collections/'+number
    sign_in(browser,'jordan')
    page=browser.get(path);assert page.status_code==200,page.text
    for label in ('Cedar sources','Search and ask','Rebuild embedding space','notes.txt','Collections'):
        assert label in page.text
    helper='Collections make human evaluation across multiple models repeatable'
    assert helper not in page.text and '>All collections</a>' not in page.text
    assert page.text.index('Delete collection and sources') < page.text.index('>Embedding space</summary>')
    assert helper in browser.get('/collections').text
    source=browser.get(path+'/sources/'+chunk)
    assert source.status_code==200 and '&lt;script&gt;untrusted source&lt;/script&gt;' in source.text
    assert '<script>untrusted source</script>' not in source.text
    downloaded=browser.get(path+'/documents/'+doc+'/download')
    assert downloaded.status_code==200 and downloaded.headers['content-disposition']=='attachment'
    bad=browser.post(path,data={'do':'query','question':'Cedar','minimum':'NaN'})
    assert bad.status_code==400 and 'numeric minimum' in bad.text
    upload=browser.post(path,data={'do':'upload','name':'extra.txt','data':base64.b64encode(b'extra source').decode()})
    assert upload.status_code==200 and 'extra.txt' in upload.text
    assert browser.post(path,data={'do':'rebuild','model':'embed'}).status_code==400
    switch.off=True
    offline=browser.get(path)
    assert offline.status_code==200 and 'notes.txt' in offline.text and 'compute is not answering' in offline.text
    switch.off=False
    sign_in(browser,'pat')
    assert browser.get(path).status_code==404 and browser.get(path+'/sources/'+chunk).status_code==404
    sign_in(browser,'jordan')
    assert browser.post('/api/v1/users/jordan',json={'do':'rename','name':'renamed-owner'}).status_code==200
    assert browser.get(path).status_code==200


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
    page=browser.get('/collections/'+number)
    assert page.status_code==200 and f'href="/requests/{request}"' in page.text
    assert 'href="/log?trace=collection-'+number+'"' in page.text
    assert '&lt;script&gt;bad&lt;/script&gt;' in page.text and '<script>bad</script>' not in page.text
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
    page=browser.get('/collections/'+number).text
    row=lambda name:page.split(f'download="{name}"')[1].split('</tr>')[0]  # noqa: E731
    assert '<span class="badge bg-secondary-lt">Stopped</span>' in row('notes.txt') and 'at your request' in row('notes.txt')
    assert 'Index / retry' in row('notes.txt') and 'Failed' not in row('notes.txt')
    assert '<span class="badge bg-orange-lt">Failed</span>' in row('other.txt')
    listing=browser.get('/collections').text  # a stopped source needs indexing; only the failure needs attention
    assert 'Needs attention' in listing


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
        def serve(route):
            if route.request.url.split('?', 1)[0] == 'http://knowledge.test/strip/stream':
                from front_helpers import serve_browser_request
                return serve_browser_request(server, 'http://knowledge.test', route)
            request=route.request
            response=server.request(request.method,request.url.replace('http://knowledge.test',''),
                content=request.post_data_buffer,headers={'HX-Request':request.headers.get('hx-request','false')})
            route.fulfill(status=response.status_code,headers={key:value for key,value in response.headers.items() if key in ('content-type','location')},body=response.content)
        context.route('http://knowledge.test/**',serve)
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
