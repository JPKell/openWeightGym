"""Private workflow history, plain-text previews and compact browser controls."""
from pathlib import Path

from test_weightroom import desk,sign_in
from test_collection_pages import seed as source_seed
from test_collections import CHAT
from weightroom.workflow_store import builtin,digest
from weightroom.knowledge import ANSWER_SYSTEM


def seed(browser,users):
    collection,doc,chunk=source_seed(browser,users)
    service=browser.app.state.conversations.state.workflows
    def populate():
        owner=users.identity('jordan');knowledge=browser.app.state.conversations.state.knowledge
        coll=knowledge.store.one(owner,collection)
        config={'version':1,'source_limit':3,'temperature':0,'outputs':{'research':1024,'draft':2048},
                'models':{s:CHAT for s in ('research','draft')},'prompts':{s:builtin(s) for s in ('research','draft')},'systems':{}}
        for step in ('research','draft'):
            system=ANSWER_SYSTEM+'\n\nWriting task:\n'+builtin(step)['body']
            config['systems'][step]={'content':system,'digest':digest(system)}
        number=service.store.create(owner,'Cedar draft','What is the budget?',.65,coll,config)
        attempt=service.store.begin(owner,number)
        service.store.sources(owner,number,attempt['epoch'],knowledge.store.chunks(owner,collection))
        service.store.receipt(owner,number,attempt['id'],{'request':'12','trace':'test','stage':'research'})
        service.store.usage(owner,number,attempt['id'],{'requests':[dict(request='12',cost=None,prompt_tokens=22,output_tokens=8)],'cost':None})
        service.store.finish(owner,number,attempt,'review_research',{'answer':'<script>research as data</script>\nThe budget is 47.','source_ids':[chunk],'abstain':False})
        service.store.accept(owner,number,'research')
        attempt=service.store.begin(owner,number)
        service.store.finish(owner,number,attempt,'failed_draft',error='Draft transport failed. Accepted research is retained.')
        return number
    return browser.portal.call(populate)


def test_workflow_forms_history_and_offline_owner_access(desk):
    browser,switch,users=desk;number=seed(browser,users);path='/workflows/'+number;api=f'/api/v1/workflows/{number}'
    sign_in(browser,'jordan')
    assert browser.get(path).status_code==200 and browser.get('/workflows').status_code==200  # the React page
    run=browser.get(api).json()['workflow']
    assert run['title']=='Cedar draft' and run['question']=='What is the budget?' and run['research_accepted']
    assert run['next_action']=='Resume / retry draft' and run['state']=='failed_draft' and run['step']==2
    assert run['research']['answer'].startswith('<script>research as data</script>')  # React writes it as text
    assert run['attempts'][0]['usage']['prompt_tokens']==22 and run['attempts'][0]['usage']['cost'] is None
    assert run['config']['prompts']['research']['version']==1 and run['config']['systems']['draft']['digest']
    listing=browser.get('/api/v1/workflows').json()
    assert [r['title'] for r in listing['workflows']]==['Cedar draft'] and listing['counts']['attention']==1
    assert {p['kind'] for p in listing['prompts']}=={'research','draft'} and listing['collections'][0]['title']=='Cedar sources'
    response=browser.post('/api/v1/workflows',json={'do':'prompt','name':'Brief','kind':'research','body':'Keep source facts. <script>prompt as data</script>'})
    assert response.status_code==200 and response.json()['said']=='Prompt version saved.'
    response=browser.post('/api/v1/workflows',json={'do':'prompt','name':'Brief','kind':'research','body':'A later immutable version.'})
    assert response.status_code==200
    assert sorted(p['version'] for p in browser.get('/api/v1/workflows').json()['prompts'] if p['name']=='Brief')==[1,2]
    bad=browser.post('/api/v1/workflows',json={'do':'create','title':'x','minimum':'2'})
    assert bad.status_code==400 and bad.json()['error']['message']=='Enter a similarity from 0 to 1.'
    assert browser.post('/api/v1/workflows',json={'do':'start'}).status_code==400
    assert browser.post(api,json={'do':'unknown'}).status_code==400
    switch.off=True
    offline=browser.get(api)
    assert offline.status_code==200 and 'research as data' in offline.json()['workflow']['research']['answer']
    switch.off=False;sign_in(browser,'sam')
    assert browser.get(path).status_code==404 and browser.get(api).status_code==404
    assert browser.post(api,json={'do':'delete'}).status_code==404
    sign_in(browser,'jordan')
    assert browser.post(api,json={'do':'delete'}).status_code==200
    assert browser.get(path).status_code==404 and browser.get(api).status_code==404


def test_workflow_pages_and_prompt_versions_in_chromium(desk):
    from playwright.sync_api import sync_playwright,expect
    from front_helpers import serve_browser_request
    server,_,users=desk;number=seed(server,users);sign_in(server,'jordan')
    folder=Path('data/m106-verification');folder.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as engine:
        browser=engine.chromium.launch(headless=True, args=["--disable-gpu"]);context=browser.new_context()
        # This layout test serves finite responses; do not route the live telemetry SSE.
        context.add_init_script('window.EventSource = class { close() {} };')
        page=context.new_page();errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        context.route('http://workflow.test/**',lambda route:serve_browser_request(server,'http://workflow.test',route))
        for width in (1440,390,320):
            page.set_viewport_size({'width':width,'height':1000})
            page.goto('http://workflow.test/workflows/'+number)
            expect(page.get_by_role('button',name='Resume / retry draft')).to_be_visible()
            expect(page.locator('#research-output')).to_contain_text('<script>research as data</script>')
            page.locator('#workflow-configuration > summary').click()
            expect(page.get_by_text('Effective system prompt').first).to_be_visible()
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.screenshot(path=str(folder/f'workflow-{width}.png'),full_page=True)
        page.goto('http://workflow.test/workflows')
        page.get_by_role('button',name='Prompt library').click()
        page.locator('#prompt-name').fill('Browser prompt')
        page.locator('#prompt-body').fill('Write a brief source-based note.')
        page.get_by_role('button',name='Save new prompt version').click()
        expect(page.get_by_text('Browser prompt · research · v1',exact=True)).to_be_visible()
        assert not errors
        browser.close()
