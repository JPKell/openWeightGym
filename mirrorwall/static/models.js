(() => {
  'use strict';
  const $ = id => document.getElementById('mw-' + id);
  const params = new URLSearchParams(location.search);
  let node = params.get('node') || '', defaultNode = '';
  const video=document.getElementById('image-studio')?.dataset.mediaKind==='video';
  const Profiles=video?SuiteVideoProfiles:SuiteImageProfiles;
  const components=video?['text_encoder','vae','high_noise_diffusion_model','audio_vae','embeddings_connectors','byt5','clip_vision','latent_upscaler','tae']:['text_encoder','vae','clip_l','clip_g','tokenizer','control_net'];
  const SLOTS=['diffusion',...components,...(video?[]:['upscaler'])];
  const FAMILIES = Profiles.labels;
  const modelDrafts = new Map();
  const dialog = document.getElementById('model-dialog');
  let loraFiles = [], nodeCards = [], nodeCardsByNode = {}, enginesByNode = {}, models = [], selected = null, checking = 0, timer = null, initialized = false, refreshing = 0, filtering = 0;
  const modelKey = model => model ? JSON.stringify([model.node, model.name]) : '';
  const activeNode = () => selected?.node || node || defaultNode;
  const publish = () => document.dispatchEvent(new CustomEvent('weightroom:image-inventory',{
    detail:{models:models.filter(model=>!node || model.node===node),node}}));
  const message = error => { $('message').hidden = !error; $('message').textContent = error || ''; };
  const element = (tag, text, className) => { const one = document.createElement(tag); if (text !== undefined) one.textContent = text; if (className) one.className = className; return one; };
  function fileOption(path, machine = activeNode()) {
    const parts=path.split('/').filter(Boolean), folder=parts.at(-2) || '/', filename=parts.at(-1) || path;
    const option=new Option(machine+' · '+folder+' · '+filename,path);
    option.title=path; option.dataset.machine=machine;
    return option;
  }
  /** Select `path` on `machine`; another node's copy only stands in when this one is not listed, unless `add` lists it. */
  function pick(select, path, machine, add = false) {
    const options = [...select.options].filter(option => option.value === path);
    let option = options.find(one => one.dataset.machine === machine);
    if (!option && add) { option = fileOption(path, machine); select.add(option); }
    option ||= options[0];
    if (option) option.selected = true;
    window.suiteFilterOptions?.(select.closest('form'));
  }
  const choose = (input, path, machine) => pick(input, path, machine || activeNode());
  async function api(body, path = '', target = body ? activeNode() : '') {
    const query = target ? '?node=' + encodeURIComponent(target) : '';
    const response = await fetch((video?'/video-models':'/mirrorwall-models') + path + query, {method: body ? 'POST' : 'GET', cache: 'no-store', headers: body ? {'content-type':'application/json'} : {}, body: body ? JSON.stringify(body) : undefined});
    if (response.redirected) { location.href = '/sign-in'; throw new Error('Please sign in again.'); }
    const value = await response.json();
    if (!response.ok) throw new Error(value.error?.message || 'Image model management failed.');
    return value;
  }
  /** The profile the form describes; `strict` refuses unreadable JSON, otherwise it is left out so the files can still be checked. */
  function draft(strict = true) {
    const parsed = (name, fallback) => { try { return ['defaults','limits'].includes(name) ? SuiteModelFields.read('mw-' + name) : JSON.parse($(name).value); } catch (error) {
      // Only unreadable JSON is a syntax error; a key that belongs in a labelled field says which one (QA-065).
      if (strict) throw error instanceof SyntaxError ? new Error('The ' + name + ' field is not valid JSON.') : error;
      return fallback;
    } };
    const profile = {...selected?.sdcpp, family:$('family').value, split_mode:$('split').value, components:{},
      host_ram_mib:Number($('ram').value), ...(!video?{reference_megapixels:Number($('ref-mp').value)}:{mode:'vid_gen'}), threads:Number($('threads').value), staged:$('staged').checked,
      defaults:parsed('defaults', {}), limits:parsed('limits', {}), loras:parsed('loras', {})};
    if(video) {if($('recipe').value) profile.recipe=$('recipe').value;else delete profile.recipe;}
    components.forEach(name => { if ($(name).value.trim()) profile.components[name] = $(name).value.trim(); });
    if (!video && $('upscaler').value.trim()) profile.upscaler = $('upscaler').value.trim(); else delete profile.upscaler;
    if ($('vram').value.trim()) profile.vram_limit_gib = $('vram').value.split(',').map(Number); else delete profile.vram_limit_gib;
    delete profile.layer_weights;
    const gpus = SuiteHardware.read('mw', profile.split_mode === 'single' ? 1 : 2);
    if (gpus === 0) profile.split_mode = 'single';
    return {engine:'sdcpp', flags:{model:$('diffusion').value.trim(),'ctx-size':0}, sdcpp:profile, gpus, alone:video || Boolean(profile.components.control_net) || $('alone').checked};
  }
  /** Video models and an SDXL ControlNet are admitted alone: lock "Keep GPUs to itself" on and say why. */
  function syncExclusive() {
    const why = video ? 'Video models always keep their GPUs to themselves.'
      : $('control_net').value.trim() ? 'A ControlNet adds memory beside the model, so the model keeps its GPUs to itself.' : '';
    if (why) $('alone').checked = true;
    $('alone').disabled = Boolean(why);
    $('alone-why').textContent = why; $('alone-why').hidden = !why;
  }
  function familyDefaults() {
    return Profiles.spec($('family').value).defaults;
  }
  function setFamily(family) {
    $('family').value = family;
    if (!selected) SuiteModelFields.load('mw-defaults', familyDefaults());
    if (!selected && family === 'sdxl') SuiteModelFields.load('mw-limits', {...SuiteModelFields.read('mw-limits'), max_references: 1});
    if (!selected && Profiles.spec(family).textOnly) SuiteModelFields.load('mw-limits', {...SuiteModelFields.read('mw-limits'), max_references:0});
    familyHelp();
    remember();
    recheck(0);
  }
  function familyHelp() {
    Profiles.help($('family-help'),$('family').value,values=>{
      SuiteModelFields.load('mw-defaults',values); remember(); recheck(0);
    });
  }
  /** Show, for each part, whether it is right for these diffusion weights, and what to use or get instead. */
  function render(found) {
    const box = $('check'); box.replaceChildren();
    const ready = found.ready;
    const head = element('div', undefined, 'mw-check-head ' + (ready ? 'is-ready' : 'is-missing'));
    const missing = found.slots.filter(one => ['missing', 'wrong'].includes(one.status) || (one.status === 'unused' && one.found)).length + found.loras.filter(one => one.status !== 'ok').length;
    head.append(element('strong', ready ? '✓ Everything this model needs is here' : !$('diffusion').value.trim() ? 'Choose the diffusion weights to see what this model needs' : '✗ ' + missing + ' part' + (missing === 1 ? '' : 's') + ' to fix before it can run'));
    if (found.variant_label) head.append(element('span', 'Detected: ' + found.variant_label, 'badge text-bg-secondary ms-2'));
    box.append(head);
    // Weights of a family this page does not offer (an image checkpoint in video setup) keep the chosen family (QA-024).
    if (found.detected_family && !found.family_matches && !(found.detected_family in FAMILIES)) {
      const wrong = $('family-warning').content.firstElementChild.cloneNode(true);
      wrong.querySelector('[data-message]').textContent = 'These weights are ' + (found.variant_label || found.detected_family) + ', which is not '
        + (video ? 'a video' : 'an image') + ' model. Choose ' + (video ? 'video' : 'image') + ' diffusion weights' + (video ? ', or add these under Models → Images.' : '.');
      wrong.querySelector('button').remove(); box.append(wrong);
    } else if (found.detected_family && !found.family_matches && !selected) { setFamily(found.detected_family); return; }  // a new model takes the family its weights say
    else if (found.detected_family && !found.family_matches) {
      const wrong = $('family-warning').content.firstElementChild.cloneNode(true);
      wrong.querySelector('[data-message]').textContent = 'These weights are ' + FAMILIES[found.detected_family] + ', but the family above says ' + FAMILIES[$('family').value] + '.';
      const fix = wrong.querySelector('button'); fix.textContent = 'Use ' + FAMILIES[found.detected_family];
      fix.onclick = () => setFamily(found.detected_family); box.append(wrong);
    }
    for (const slot of found.slots) {
      if (!$(slot.slot)) continue;
      const input = $(slot.slot), says = $('says-' + slot.slot), need = $('need-' + slot.slot);
      input.classList.toggle('is-valid', slot.status === 'ok');
      input.classList.toggle('is-invalid', slot.status === 'wrong' || slot.status === 'missing' || (slot.status === 'unused' && Boolean(slot.found)));
      $('row-' + slot.slot).hidden = slot.need === 'unused' && !input.value.trim();
      need.textContent = {required: 'Required', optional: 'Optional', unused: 'Not used'}[slot.need];
      need.className = 'badge rounded-pill fw-normal ' + (slot.need === 'required' ? 'text-bg-primary' : 'text-bg-light border');
      says.replaceChildren();
      const icon = {ok: '✓', missing: '✗', wrong: '✗', optional: '○', unused: '!'}[slot.status];
      const line = element('span', icon + ' ' + slot.message, 'mw-says-' + slot.status);
      says.append(line);
      if (slot.why && slot.status !== 'ok') says.append(element('span', ' ' + slot.why, 'text-secondary'));
      const actions = element('div', undefined, 'd-flex flex-wrap gap-1 mt-1');
      for (const one of slot.choices || (slot.candidates || []).map(path => ({path}))) {
        const where = one.machine ? ' on ' + suiteNodeLabel(one.machine) : '';
        const use = element('button', 'Use ' + one.path.split('/').pop() + where, 'btn btn-outline-success btn-sm'); use.type = 'button';
        use.title = (one.machine ? one.machine + ' · ' : '') + one.path;
        use.onclick = () => { choose(input, one.path, one.machine); syncExclusive(); recheck(0); }; actions.append(use);
      }
      if (slot.get) {
        const get = element('a', 'Get ' + slot.get.file.split('/').pop() + ' from ' + slot.get.repository, 'btn btn-outline-secondary btn-sm');
        get.href = '/hub?repository=' + encodeURIComponent(slot.get.repository); actions.append(get);
      }
      if (actions.children.length) says.append(actions);
    }
    if (!$('diffusion').value.trim() || found.slots[0].status === 'wrong') {
      const list = element('p', 'Supported diffusion weights: ', 'small mb-1');
      found.get_diffusion.forEach((one, index) => {
        const link = element('a', one.label); link.href = '/hub?repository=' + encodeURIComponent(one.repository); link.title = one.repository + ' · ' + one.file;
        list.append(index ? ' · ' : '', link);
      });
      box.append(list);
    }
    for (const lora of found.loras) box.append(element('div', (lora.status === 'ok' ? '✓ ' : '✗ ') + 'LoRA ' + lora.name + ': ' + lora.message, 'small mw-says-' + (lora.status === 'ok' ? 'ok' : 'wrong')));
    if (!ready && $('diffusion').value.trim()) box.append(element('p', selected ? 'Choose compatible files on this node, or copy them here from Files.' : 'Choose compatible files from the library. Saving copies and verifies the bundle on every selected node.', 'mw-model-note mb-0 mt-2'));
  }
  async function check(mine) {
    try {
      const found = await api({settings: draft(false), new:!selected,
        source_machine:$('diffusion').selectedOptions[0]?.dataset.machine || activeNode()}, '/check');
    if (mine === checking) render(found);
    } catch (error) { if (mine === checking) $('check').replaceChildren(element('p', 'The files could not be checked: ' + error.message, 'text-secondary small')); }
  }
  function recheck(wait = 450) { clearTimeout(timer); const mine=++checking; timer = setTimeout(() => check(mine), wait); }
  function remember() {
    if (!dialog?.open) return;
    const controls=[...$('model-form').querySelectorAll('input,select,textarea')].filter(input=>input.id || input.name).map(input=>({id:input.id,name:input.name,value:input.value,checked:input.checked}));
    const loras=[...$('lora-rows').querySelectorAll('tr:not([data-empty-row])')].map(row=>Object.fromEntries([...row.querySelectorAll('[data-lora-field]')].map(input=>[input.dataset.loraField,input.type==='checkbox'?input.checked:input.value])));
    modelDrafts.set(modelKey(selected),{controls,loras});
  }
  function fill(model) {
    selected = model; const profile = model?.sdcpp || {};
    $('model-form').querySelectorAll('[data-filter-options]').forEach(search => { search.value = ''; }); window.suiteFilterOptions?.($('model-form'));
    $('cards').textContent = 'Enabled: ' + ((nodeCardsByNode[activeNode()] || nodeCards).join(', ') || 'none');
    const runtime=(enginesByNode[activeNode()]?.engines || []).find(one=>one.id==='sdcpp');
    $('runtime').hidden=Boolean(runtime?.available);
    $('runtime').textContent=runtime?.why || 'Optional runtime: install with scripts/install-sdcpp.sh on this compute node. Manual directions are in Docs → Deployment and operations → Installation.';
    $('install-targets').hidden=Boolean(model); $('target-note').hidden=Boolean(model);
    $('model-form').querySelector('section[aria-label="Hardware"] .scope-badge').textContent=model?'This node':'Selected nodes';
    $('heading').textContent = model ? model.name : 'Add ' + (video ? 'video' : 'image') + ' model';
    $('model-form').querySelector('[type=submit]').textContent = model ? 'Save model' : 'Add model';
    // Removal is confirmed on the model's own page, which keeps its files (QA-084).
    $('remove').hidden = !model; if (model) $('remove').href = '/models/' + encodeURIComponent(model.name) + '?node=' + encodeURIComponent(activeNode());
    const choose = (name, value) => value ? pick($(name), value, activeNode(), true) : $(name).value='';
    $('name').value = model?.name || ''; $('name-note').hidden = !model; choose('diffusion', model?.flags?.model);
    for (const name of components) choose(name, profile.components?.[name]);
    $('family').value = profile.family || (video?'wan2.1':'flux2-klein'); $('split').value = profile.split_mode || 'single';
    SuiteHardware.set('mw', model?.gpus ?? 1, nodeCardsByNode[activeNode()] || nodeCards);
    document.querySelector('[data-image-split]').hidden = model?.gpus === 0;
    $('ram').value = profile.host_ram_mib || 8192; $('vram').value = profile.vram_limit_gib?.join(',') || '';
    $('alone').checked = video || model?.alone || false;
    if(!video) $('ref-mp').value = profile.reference_megapixels || 1; $('threads').value = profile.threads || 4;
    if(!video) choose('upscaler', profile.upscaler); $('staged').checked = profile.staged !== false;
    SLOTS.forEach(name => Array.from($(name).options).forEach(option => {
      option.disabled = Boolean(model && option.value && option.value !== $(name).value &&
        option.dataset.machine !== activeNode());
    }));
    SuiteModelFields.load('mw-defaults', profile.defaults || familyDefaults());
    SuiteModelFields.load('mw-limits', profile.limits || (video?Profiles.spec($('family').value).limits:{max_width:1024,max_height:1024,max_pixels:1048576,max_steps:50,max_images:8,max_references:2}));
    $('loras').value = JSON.stringify(profile.loras || {}, null, 2); renderLoras(); $('saved').textContent = '';
    if(video) $('recipe').value=profile.recipe || '';
    $('measurement').textContent = model?.measured ? 'Reserved per GPU: ' + model.measured.mib.join(', ') + ' MiB · ' + model.measured.at : 'No qualified full-workflow memory envelope yet.';
    if (model?.image_profile) $('measurement').textContent += ' Observed GPU peaks: ' + model.image_profile.gpu_peak_mib.join(', ') + ' MiB; host RSS peak: ' + model.image_profile.rss_peak_mib + ' MiB.';
    const saved=modelDrafts.get(modelKey(model));
    if(saved) {
      saved.controls.forEach(row=>{const input=row.id?document.getElementById(row.id):[...$('model-form').querySelectorAll('input')].find(input=>input.name===row.name && input.value===row.value); if(input) {input.value=row.value; if(row.checked!==undefined) input.checked=row.checked;}});
      document.querySelector('[data-hardware-prefix="mw"] [data-hardware-mode]:checked')?.dispatchEvent(new Event('change',{bubbles:true}));
      $('lora-rows').replaceChildren(); saved.loras.forEach(one=>addLora(one.name,one));
    }
    syncExclusive();
    familyHelp();
    recheck(0);
  }
  async function refresh() {
    const mine=++refreshing, value=await api(); if(mine!==refreshing) return;
    models = value.models.map(model=>({...model,node:model.node || 'compute'})); nodeCards = value.cards;
    nodeCardsByNode=value.node_cards || {}; defaultNode=value.default_node || 'compute';
    enginesByNode=value.node_engines || Object.fromEntries(value.nodes.map(one=>[one.name,value.engines]));
    $('node').replaceChildren(new Option('All', ''));
    value.nodes.forEach(one => $('node').add(new Option(one.name + ' · ' + ({unknown:'status not reported',offline:'not reachable',unavailable:'not reachable',ready:'available'}[one.state] || one.state || 'status not reported'), one.name))); $('node').value = node;
    const choices=$('install-targets').querySelector('[data-target-choices]');
    const before=[...choices.querySelectorAll('input:checked')].map(input=>input.value), first=!choices.children.length;
    choices.replaceChildren();
    value.nodes.forEach(one=>{
      const label=$('node-target').content.firstElementChild.cloneNode(true), input=label.querySelector('input');
      input.value=one.name; input.disabled=one.accepting_work===false;
      input.checked=!input.disabled && (first?one.name===(node || defaultNode):before.includes(one.name));
      label.querySelector('[data-node-name]').textContent=one.name;
      label.querySelector('[data-node-state]').textContent=input.disabled?' '+(one.lifecycle || 'disabled'):one.state==='ready'?'':' '+({unknown:'status not reported',offline:'not reachable',unavailable:'not reachable',sleeping:'asleep'}[one.state] || one.state || 'status not reported');
      choices.append(label);
    });
    if(initialized) publish();
  }
  async function files() {
    const response = await fetch('/model-files', {cache:'no-store'});
    const found = await response.json();
    if (!response.ok) throw new Error(found.error?.message || 'Model files could not be listed.');
    const listed = found.nodes.flatMap(source => source.files.filter(file => !file.moving).map(file => ({...file, machine:source.name})));
    const image = file => file.facts?.what === 'image' || file.facts?.image_component;
    // Any language model can be a text encoder, so that list keeps every model file; the check says whether it fits.
    const encoder = file => image(file) || file.facts?.what === 'model' || file.facts?.image_identity?.kind === 'text_encoder';
    SLOTS.forEach(name => {
      $(name).replaceChildren(new Option(name === 'diffusion' ? 'Choose diffusion weights' : 'No file', ''));
      listed.filter(name === 'text_encoder' ? encoder : image).forEach(file => $(name).add(fileOption(file.path,file.machine)));
    });
    loraFiles = listed.filter(file => file.facts?.image_identity?.kind === 'lora' || file.facts?.kind === 'lora');
    $('lora-rows').querySelectorAll('select[data-lora-field="file"]').forEach(select => loraChoices(select, select.value));
    window.suiteFilterOptions?.($('model-form'));
  }
  function renderLoras() {
    const values = JSON.parse($('loras').value || '{}');
    if (!values || Array.isArray(values) || typeof values !== 'object') throw new Error('LoRAs must be a JSON object.');
    $('lora-rows').replaceChildren();
    for (const [name, entry] of Object.entries(values)) addLora(name, entry);
  }
  /** List the library's LoRA files like the model file choices; an existing model keeps to copies on its own node. */
  function loraChoices(select, value = '') {
    select.replaceChildren(new Option('Choose a LoRA file', ''));
    loraFiles.forEach(file => select.add(fileOption(file.path, file.machine)));
    if (value) pick(select, value, activeNode(), true); else select.value = '';
    Array.from(select.options).forEach(option => {
      option.disabled = Boolean(selected && option.value && option.value !== select.value &&
        option.dataset.machine !== activeNode());
    });
  }
  function addLora(name = '', entry = {}) {
    const row = $('lora-row').content.firstElementChild.cloneNode(true);
    row.querySelector('[data-lora-field="name"]').value = name;
    row.querySelector('[data-lora-field="scale"]').value = entry.scale ?? 1;
    loraChoices(row.querySelector('[data-lora-field="file"]'), entry.file || '');
    row.querySelector('[data-lora-field="file"]').addEventListener('change', event => {
      const label = row.querySelector('[data-lora-field="name"]');
      if (!label.value.trim() && event.target.value) label.value = event.target.value.split('/').pop().replace(/\.[^.]+$/, '');
    });
    if(video)row.querySelector('[data-lora-field="is_high_noise"]').checked=entry.is_high_noise===true || entry.is_high_noise==='true';
    row.querySelector('[data-remove-lora]').onclick = () => {
      row.remove();
      try { syncLoras(); recheck(0); message(''); } catch (error) { message(error.message); }
      remember();
    }; $('lora-rows').append(row);
  }
  function syncLoras() {
    const raw = JSON.parse($('loras').value || '{}');
    if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw new Error('LoRAs must be a JSON object.');
    const values = {};
    for (const row of $('lora-rows').rows) {
      if (row.hasAttribute('data-empty-row')) continue;
      const field = key => row.querySelector('[data-lora-field="' + key + '"]').value;
      if (!field('name') && !field('file')) continue;
      if (!field('name') || !field('file')) throw new Error('Each LoRA needs a name and a file.');
      if (Object.hasOwn(values, field('name'))) throw new Error('LoRA names must be unique.');
      Object.defineProperty(values, field('name'), {value:{file:field('file'), scale:Number(field('scale')), ...(video?{is_high_noise:row.querySelector('[data-lora-field="is_high_noise"]').checked}:{})}, enumerable:true});
    }
    $('loras').value = JSON.stringify(values, null, 2);
  }
  $('add-lora').onclick = () => addLora();
  $('loras').addEventListener('change', () => { try { renderLoras(); recheck(0); message(''); } catch (error) { message(error.message); } });
  $('lora-rows').addEventListener('change', () => { try { syncLoras(); recheck(0); message(''); } catch (error) { message(error.message); } });
  document.querySelector('[data-hardware-prefix="mw"]').addEventListener('change', () => {
    const gpus = (() => { try { return SuiteHardware.read('mw'); } catch { return []; } })();
    document.querySelector('[data-image-split]').hidden = gpus === 0;
    if (gpus === 0 || Array.isArray(gpus) && gpus.length === 1) $('split').value = 'single';
    if (Array.isArray(gpus) && gpus.length > 1 && $('split').value === 'single') $('split').value = 'components';
  });
  $('split').addEventListener('change', () => { delete document.querySelector('[data-hardware-prefix="mw"]').dataset.automaticGpus; });
  $('new').onclick = () => {remember(); fill(null); dialog.showModal(); $('name').focus();};
  $('node').onchange = () => {
    node=$('node').value;
    const next=new URL(location.href);
    if(node) next.searchParams.set('node',node); else next.searchParams.delete('node');
    history.replaceState(null,'',next);
    if(!modelDrafts.has('')) $('install-targets').querySelectorAll('input').forEach(input=>{
      input.checked=!input.disabled && input.value===(node || defaultNode);
    });
    publish();
    document.dispatchEvent(new CustomEvent('weightroom:image-loading'));
    const mine=++filtering;
    refresh().catch(error=>{
      if(mine===filtering) document.dispatchEvent(new CustomEvent('weightroom:image-error',{detail:{message:error.message}}));
    });
  };
  const eventModel = event => models.find(model=>model.name===event.detail.name && (!event.detail.node || model.node===event.detail.node)) || null;
  document.addEventListener('weightroom:image-select',event=>{if(!dialog.open) fill(eventModel(event));});
  document.addEventListener('weightroom:image-edit',event=>{fill(eventModel(event)); dialog.showModal();});
  dialog.addEventListener('close',remember);
  dialog.addEventListener('cancel',remember);
  $('model-form').addEventListener('input',remember);
  $('model-form').addEventListener('change',remember);
  $('family').onchange = () => setFamily($('family').value);
  if (!video) $('control_net').addEventListener('change', syncExclusive);
  [...SLOTS, 'loras'].forEach(name => { $(name).addEventListener('input', () => recheck()); $(name).addEventListener('change', () => recheck(0)); });
  $('model-form').onsubmit = async event => {
    event.preventDefault();
    try {
      syncLoras();
      const machines=[...$('install-targets').querySelectorAll('input:checked:not(:disabled)')].map(input=>input.value);
      if(!selected && !machines.length) {message('Choose at least one destination node.'); $('install-targets').scrollIntoView({block:'center'}); return;}
      // A changed name is given first, on every node that holds the model; the settings are then saved under it.
      let renamed = null;
      if (selected && $('name').value.trim() !== selected.name) {
        renamed = await api({name:selected.name, to:$('name').value.trim()}, '/rename');
        modelDrafts.delete(modelKey(selected)); selected = {...selected, name:renamed.name};
      }
      const answer = await api({name:$('name').value.trim(), settings:draft(), new:!selected,
        source_machine:$('diffusion').selectedOptions[0]?.dataset.machine || activeNode(),...(!selected?{machines}:{})});
      if(Array.isArray(answer.jobs)) {
        const query=new URLSearchParams({kind:'image'}); answer.jobs.forEach(job=>query.append('install',job.id));
        location.href='/models?'+query; return;
      }
      if (answer.kind === 'model-install') { location.href = '/models?kind=image&install=' + encodeURIComponent(answer.id); return; }
      const savedNode=activeNode(); modelDrafts.delete(modelKey(selected));
      await refresh(); fill(models.find(one => one.name === answer.name && one.node===savedNode)); $('saved').textContent = renamed ? 'Renamed from ' + renamed.was + ' and saved.' : 'Saved.'; message('');
      dialog.close(); document.dispatchEvent(new CustomEvent('weightroom:image-saved',{detail:{name:answer.name,node:savedNode}}));
    } catch (error) { message(error.message); }
  };
  Promise.all([refresh(), files()]).then(() => {
    initialized=true;
    publish();
    if (params.has('new')) {fill(null); dialog.showModal();}
    if (params.has('file')) { fill(null); if (!Array.from($('diffusion').options).some(one => one.value === params.get('file'))) $('diffusion').add(fileOption(params.get('file'))); $('diffusion').value = params.get('file'); dialog.showModal(); recheck(0); }
  }).catch(error => {
    message(error.message);
    document.dispatchEvent(new CustomEvent('weightroom:image-error',{detail:{message:error.message}}));
  });
})();
