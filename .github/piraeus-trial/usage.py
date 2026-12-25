import json,sys
d=json.load(sys.stdin); n=d['node']; t=0
print('  %s node: cpu %dm, working set %d MiB'%(sys.argv[1],n['cpu']['usageNanoCores']/1e6,n['memory']['workingSetBytes']/2**20))
for p in sorted(d['pods'],key=lambda p:p['podRef']['name']):
    if p['podRef']['namespace'] in ('piraeus-datastore','vw') and p.get('memory'):
        m=p['memory']['workingSetBytes']/2**20; t+=m
        print('    %-52s %4dm %4d MiB'%(p['podRef']['name'],p['cpu'].get('usageNanoCores',0)/1e6,m),{c['name']:round(c['memory']['workingSetBytes']/2**20) for c in p['containers']})
print('    total %d MiB'%t)
