# Prints every change of the node, pod and VolumeAttachment state until killed.
import datetime, json, subprocess, sys, time
last = {}
def get(what):
    out = subprocess.run(['bash', '-c', '. "$0/lib.sh"; k get ' + what + ' -o json', sys.argv[1]], capture_output=True, text=True, timeout=40).stdout
    return json.loads(out)['items']
def show(key, value):
    if last.get(key) != value:
        last[key] = value
        print(' ', datetime.datetime.now(datetime.timezone.utc).strftime('%T'), key, value, flush=True)
while True:
    try:
        for n in get('nodes'):
            ready = [c['status'] for c in n['status']['conditions'] if c['type'] == 'Ready'][0]
            taints = [t['key'].split('/')[-1] + ':' + t['effect'] for t in n['spec'].get('taints', [])]
            show('node ' + n['metadata']['name'], 'ready=' + ready + ' ' + ','.join(taints) + ' attached=' + str(len(n['status'].get('volumesAttached', []))) + ' inUse=' + str(len(n['status'].get('volumesInUse', []))))
        for p in get('pods -n vw'):
            m = p['metadata']; show('pod', ' '.join([m['uid'][:6], p['spec'].get('nodeName', '-'), p['status']['phase'], 'deleting' if 'deletionTimestamp' in m else '']))
        vas = get('volumeattachments')
        show('attachments', '; '.join(' '.join([v['metadata']['name'][-6:], v['spec']['nodeName'], 'attached=' + str(v.get('status', {}).get('attached')), 'deleting' if 'deletionTimestamp' in v['metadata'] else '', str(v['metadata'].get('finalizers')), str(v.get('status', {}).get('detachError', {}).get('message', ''))[:300]]) for v in vas) or 'none')
    except Exception as e:
        show('error', type(e).__name__)
    time.sleep(2)
