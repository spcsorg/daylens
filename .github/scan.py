# scan.py <folder>: what a Daylens package carries. Prints kinds and paths, never a found value.
import collections, hashlib, os, re, sys

root = sys.argv[1]
# The firm's name, as a digest so it isn't written here.
FIRM = {'c21a2dd112b6352e9c95842c16033824918c73fa061b6d2f5bda5b7fa84fab00'}
SECRETS = {
    'private key': rb'-----BEGIN [A-Z ]*PRIVATE KEY-----[\sA-Za-z0-9+/=\\rn]{100,}',
    'secret key': rb'\bsk_(?:live|test)_[A-Za-z0-9]{20,}',
    'anthropic key': rb'sk-ant-[A-Za-z0-9_-]{24,}',
    'openai key': rb'\bsk-(?:proj|svcacct)-[A-Za-z0-9_-]{24,}',
    'database address with a password': rb'postgres(?:ql)?://[^\s"\'<>/$]+:[^\s"\'<>/$]+@[a-z0-9.-]+\.[a-z]{2,}',
    'github token': rb'\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{36,}',
    'aws key': rb'\bAKIA[0-9A-Z]{16}\b',
    'posthog personal key': rb'\bphx_[A-Za-z0-9]{30,}',
    'webhook secret': rb'\bwhsec_[A-Za-z0-9+/=]{24,}',
    'slack token': rb'\bxox[abp]-[0-9]{8,}-[A-Za-z0-9-]{20,}',
    'tigris or s3 secret': rb'\b(?:tsec|tid)_[A-Za-z0-9_+=-]{20,}',
}
DATA = re.compile(r'\.(?:csv|xlsx?|sqlite3?|db|env|pem|key|p12|pfx|dump|sql)$|(?:^|/)\.env', re.I)
EMAIL = re.compile(rb'[A-Za-z0-9._%+-]{2,}@([A-Za-z0-9-]+\.(?:com|org|net|io|dev|rw|co|ai|app))\b')
HOST = re.compile(rb'https?://([A-Za-z0-9.-]+\.[A-Za-z]{2,})')
HOME = re.compile(rb'(?:/Users/|/home/|C:\\Users\\)([A-Za-z0-9._-]{2,32})')

def firm(text):
    return any(hashlib.sha256(w[i:i + 8]).hexdigest() in FIRM
               for w in set(re.findall(rb'[a-z]{8,40}', text.lower())) for i in range(len(w) - 7))

def own(rel):
    return '/node_modules/' not in '/' + rel

watched = []
files, found, named, data, emails, hosts, homes = [], [], [], [], collections.Counter(), set(), set()
for folder, dirs, names in os.walk(root):
    dirs[:] = [d for d in dirs if d != 'Electron Framework.framework' and not d.endswith('.lproj')]
    for name in names:
        p = os.path.join(folder, name)
        rel = os.path.relpath(p, root).replace(os.sep, '/')
        if os.path.islink(p) or name.endswith('.asar') and os.path.isdir(os.path.join(folder, 'app')):
            continue
        with open(p, 'rb') as f:
            body = f.read()
        files.append((rel, len(body)))
        bodies = [body]
        if re.search(r'\.(?:exe|dll|node)$', name, re.I):
            bodies.append(body.replace(b'\0', b''))
        for b in bodies:
            found += [(kind, rel) for kind, pattern in SECRETS.items() if re.search(pattern, b)]
            if firm(b):
                named.append(rel)
        if DATA.search(rel):
            data.append(rel)
        if own(rel):
            for b in bodies:
                got = [m.decode() for m in EMAIL.findall(b)]
                emails.update(got)
                watched += [(rel, d) for d in got if d in ('gmail.com', 'christian-tonny.dev', 'daylens.app')]
                hosts.update(m.decode().lower() for m in HOST.findall(b))
                homes.update(m.decode() for m in HOME.findall(b))

hide = lambda s: '(the firm)' if firm(s.encode()) else s
print('files', len(files), 'bytes', sum(n for _, n in files))
print('--- our own files')
for rel, n in sorted(files):
    if own(rel):
        print(n, rel)
print('--- packages', sorted({re.sub(r'.*/node_modules/((?:@[^/]+/)?[^/]+)/.*', r'\1', r) for r, _ in files if not own(r)}))
print('--- secrets', sorted(set(found)) or 'none')
print('--- names the firm', sorted(set(named)) or 'none')
print('--- data or key files', sorted(data) or 'none')
print('--- email domains in our files', {hide(k): v for k, v in emails.items()} or 'none')
print('--- where the personal or Daylens addresses are', sorted(set(watched)) or 'none')
print('--- web hosts in our files', sorted({hide(h) for h in hosts}))
print('--- home folders in our files', sorted(homes) or 'none')
