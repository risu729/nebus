# Opens a copy of the data folder read from standard input as a tar file.
import io, os, sqlite3, sys, tarfile, tempfile
d = tempfile.mkdtemp()
tarfile.open(fileobj=io.BytesIO(sys.stdin.buffer.read())).extractall(d, filter='data')
print('  files', {f: os.path.getsize(os.path.join(d, f)) for f in sorted(os.listdir(d)) if os.path.isfile(os.path.join(d, f))})
c = sqlite3.connect(os.path.join(d, 'db.sqlite3'))
print('  integrity', c.execute('pragma integrity_check').fetchone()[0], 'users', c.execute('select count(*) from users').fetchone()[0], 'items', c.execute('select count(*) from ciphers').fetchone()[0])
