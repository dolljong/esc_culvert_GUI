import sys, zlib, struct, os
fn, outdir = sys.argv[1], sys.argv[2]
d = open(fn,'rb').read()
os.makedirs(outdir, exist_ok=True)
print('header:', d[4:0x40].split(b'\0')[0])
p = 0x204; i = 0
while p < len(d):
    n = struct.unpack_from('<I', d, p)[0]
    blob = d[p+4:p+4+n]
    try:
        raw = zlib.decompress(blob)
    except Exception as e:
        print('fail at', hex(p), n, e); break
    open(f'{outdir}/blk{i:03d}.bin','wb').write(raw)
    print(f'blk{i:03d} off={p:#x} comp={n} raw={len(raw)}')
    p += 4+n; i += 1
print('end', p, len(d))
