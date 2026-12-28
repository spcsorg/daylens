# Tonny's Mac has a slow line but already holds Electron and Node, so only what they don't have is sent.
# delta.py make <folder> <electron zip> <node> <out.tar.xz>
# delta.py apply <delta.tar.xz> <electron zip> <node> <parent folder>
import hashlib, io, json, os, stat, sys, tarfile, zipfile
STEP = 16384
sha = lambda b: hashlib.sha256(b).hexdigest()

def references(electron, node):
    z = zipfile.ZipFile(electron)
    refs = {'electron:' + i.filename: (lambda n=i.filename: z.read(n)) for i in z.infolist() if not i.is_dir() and not stat.S_ISLNK(i.external_attr >> 16)}
    refs['node:node'] = lambda: open(node, 'rb').read()
    return refs

def make(folder, electron, node, out):
    refs = references(electron, node)
    held, by_name, by_sha = {}, {}, {}
    for name, read in refs.items():
        data = read()
        by_sha[sha(data)] = name
        if len(data) > 200_000: held[name] = data; by_name[os.path.basename(name.split(':', 1)[1])] = name
    entries, blob = [], io.BytesIO()
    root = os.path.abspath(folder)
    for at, dirs, files in os.walk(root):
        for d in list(dirs):
            p = os.path.join(at, d); rel = os.path.relpath(p, root)
            if os.path.islink(p): entries.append(['l', rel, os.readlink(p)]); dirs.remove(d)
            else: entries.append(['d', rel])
        for f in files:
            p = os.path.join(at, f); rel = os.path.relpath(p, root)
            if os.path.islink(p): entries.append(['l', rel, os.readlink(p)]); continue
            data = open(p, 'rb').read(); mode = os.stat(p).st_mode & 0o777; whole = sha(data)
            if whole in by_sha: entries.append(['f', rel, mode, whole, len(data), [[by_sha[whole], 0, len(data)]]]); continue
            ref = by_name.get(f)
            parts, base = [], held.get(ref, b'') if ref else b''
            for o in range(0, len(data), STEP):
                piece = data[o:o + STEP]
                same = ref and base[o:o + STEP] == piece
                if not same: blob.write(piece)
                src = ref if same else ''
                if parts and parts[-1][0] == src: parts[-1][2] += len(piece)
                else: parts.append([src, o, len(piece)])
            entries.append(['f', rel, mode, whole, len(data), parts])
    body = blob.getvalue(); index = json.dumps({'name': os.path.basename(root), 'entries': entries}).encode()
    with tarfile.open(out, 'w:xz', preset=9) as t:
        for name, data in (('index.json', index), ('blob', body)):
            info = tarfile.TarInfo(name); info.size = len(data); t.addfile(info, io.BytesIO(data))
    print(f'{len(entries)} entries, {len(body)} bytes to send, {os.path.getsize(out)} packed')

def apply(delta, electron, node, parent):
    refs, cache = references(electron, node), {}
    with tarfile.open(delta) as t:
        index = json.loads(t.extractfile('index.json').read()); blob = t.extractfile('blob').read()
    root = os.path.join(os.path.abspath(parent), index['name']); at = 0
    if os.path.exists(root): sys.exit(root + ' is already there')
    os.makedirs(root)
    for e in index['entries']:
        p = os.path.join(root, e[1])
        if e[0] == 'd': os.makedirs(p, exist_ok=True); continue
        os.makedirs(os.path.dirname(p), exist_ok=True)
        if e[0] == 'l': os.symlink(e[2], p); continue
        _, _, mode, whole, size, parts = e; data = bytearray()
        for src, o, n in parts:
            if src:
                if src not in cache: cache[src] = refs[src]()
                data += cache[src][o:o + n]
            else: data += blob[at:at + n]; at += n
        if sha(bytes(data)) != whole: sys.exit('wrong bytes in ' + e[1])
        with open(p, 'wb') as f: f.write(data)
        os.chmod(p, mode)
    print(f"{len(index['entries'])} entries, every file matches, in {root}")

{'make': make, 'apply': apply}[sys.argv[1]](*sys.argv[2:])
