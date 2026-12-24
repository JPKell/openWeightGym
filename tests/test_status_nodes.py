"""Status capacity and loaded-model table use the multi-LoadCoach inventory. How the page draws them is in
web/src/pages/status.test.tsx."""

from weightroom.app import memory_size, status_nodes


def test_cpu_loadcoach_uses_fresh_spotter_ram_from_its_physical_host():
    reading = {"memory": {"total": 16 * 2**30, "used": 4 * 2**30}}
    inventory = {"machines": [{"name": "front_cpu", "fingerprint": "same-host", "telemetry_age": None}],
                 "hosts": [{"fingerprint": "same-host", "telemetry": reading, "age": 2}]}
    assert status_nodes(inventory, 10)[0]["telemetry"] == reading
    inventory["hosts"][0]["age"] = 40
    assert "telemetry" not in status_nodes(inventory, 10)[0]


def test_current_combined_status_updates_each_named_node_without_reviving_an_offline_node():
    inventory = {"machines": [
        {"name": "compute", "state": "ready", "status_live": True},
        {"name": "worker", "state": "ready", "status_live": True},
        {"name": "offline", "state": "not answering", "status_live": False,
         "loaded": [{"model": "old", "cards": ["CUDA2"]}]},
    ]}
    now = {"memory": {"compute:CUDA0": {"total": 16000, "free": 8000, "others": 500},
                      "worker:CUDA1": {"total": 16000, "free": 4000}},
           "loaded": [{"machine": "worker", "model": "new", "state": "ready", "gpus": ["CUDA1"], "locked": True}]}
    compute, worker, offline = status_nodes(inventory, 10, now)
    assert compute["cards"][0]["card"] == "CUDA0"
    assert compute["cards"][0]["others"] == 500
    assert worker["cards"][0]["free"] == 4000 and worker["loaded"][0]["model"] == "new"
    assert offline["status_live"] is False
    assert [node["name"] for node in status_nodes({}, 10, now)] == ["compute", "worker"]


def test_memory_units_are_binary_and_explicit():
    assert memory_size(512*2**20)=='512 MiB'
    assert memory_size(2**30)=='1.0 GiB'
    assert memory_size(None)=='unavailable'


def test_status_capacity_honors_model_devices_and_preserves_unknown_memory():
    memory = {'compute:CUDA0': None, 'compute:AMD@0000:65:00.0': None,
              'worker:Intel@0000:00:02.0': None}
    inventory = {'machines': [
        {'name':'compute', 'state':'ready', 'status_live':True},
        {'name':'worker', 'state':'ready', 'status_live':True,
         'cards':[{'card':'Intel@0000:00:02.0'}]}]}
    nodes = status_nodes(inventory, 10, {'memory':memory, 'model_cards':['compute:CUDA0']})
    assert nodes[0]['cards'] == [{'card':'CUDA0','total':None,'free':None,'others':None}]
    assert nodes[1]['cards'] == []
    # Older workers retain unknown-memory CUDA devices, but not PCI-only integrated graphics.
    assert [card['card'] for card in status_nodes({},10,{'memory':memory})[0]['cards']] == ['CUDA0']


def test_status_hides_integrated_pci_entries_without_worker_policy():
    integrated = 'AMD@0000:0e:00.0'
    memory = {'CUDA0':None, integrated:None, 'Intel@0000:00:02.0':None,
              'AMD@0000:01:00.0':{'total':16384,'free':8192}}
    expected = ['CUDA0', 'AMD@0000:01:00.0']
    for prefix in ('', 'worker:'):
        nodes = status_nodes({},10,{'memory':{prefix + key:value for key,value in memory.items()}})
        assert len(nodes) == 1  # PCI addresses must not become phantom compute nodes.
        assert [card['card'] for card in nodes[0]['cards']] == expected
    inventory = {'machines':[{'name':'worker','state':'ready','status_live':True,
                              'cards':[{'card':key, **(value or {})} for key,value in memory.items()]}]}
    assert [card['card'] for card in status_nodes(inventory,10)[0]['cards']] == expected
    assert len(inventory['machines'][0]['cards']) == 4  # preserve the hardware inventory
