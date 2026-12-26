"""Whisper's individual model page uses its native profile and shared media controls."""
import pytest

from loadcoach.models import Models
from test_whispercpp import profile  # noqa: F401
from test_weightroom import desk, model_view, sign_in  # noqa: F401
from test_console_browser import browser_context, playwright


@pytest.mark.parametrize('width',[1440,390])
@pytest.mark.parametrize('theme',['light','dark'])
def test_whisper_individual_model_page_preserves_native_settings(desk,profile,tmp_path,width,theme):
    client,_,_=desk
    library=Models(str(tmp_path/'loadcoach.db'));library.put('whisper',profile)
    sign_in(client,'jordan')
    assert client.get('/models/whisper?node=compute').status_code==200
    view=model_view(client,'/models/whisper?node=compute')
    assert view['kind']=='multimedia' and view['profile']['family']=='whisper.cpp' and view['profile']['kind']=='transcription' and view['profile']['host_ram_mib']==8192
    with playwright.sync_playwright() as engine:
        browser,page=browser_context(engine,client)
        page.set_viewport_size({'width':width,'height':1000})
        page.goto('http://console.test/models/whisper?node=compute')
        page.evaluate('(theme)=>document.documentElement.setAttribute("data-bs-theme",theme)',theme)
        playwright.expect(page.locator('p',has_text='Host RAM budget')).to_contain_text('8,192 MiB')
        playwright.expect(page.get_by_role('link',name='Edit settings',exact=True)).to_have_attribute('href','/models/audio?node=compute&model=whisper')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        browser.close()
    assert library.stored('whisper')==profile
    library.db.close()
