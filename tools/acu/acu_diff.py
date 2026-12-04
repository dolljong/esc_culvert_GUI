import sys,struct
sys.stdout.reconfigure(encoding='utf-8')
name='일반암거'.encode('cp949')
fs=sys.argv[1:-1]; L=int(sys.argv[-1],0)
ds=[]
for f in fs:
    d=open(f,'rb').read(); o=d.find(bytes([len(name)])+name); ds.append(d[o:o+L])
# find runs where any differ
i=0; n=min(len(x) for x in ds)
while i<n:
    if len(set(x[i] for x in ds))>1:
        j=i
        while j<n and (len(set(x[j] for x in ds))>1 or len(set(x[j+1:j+4] for x in ds))>1): j+=1
        # try double alignment: find start s<=i such that s..s+8 covers
        cands=[]
        for s in range(max(0,i-7),i+1):
            vals=[struct.unpack_from('<d',x,s)[0] for x in ds]
            if all(v==0 or 1e-4<abs(v)<1e8 for v in vals) and any(v!=0 for v in vals):
                cands.append((s,vals))
        if cands:
            s,vals=cands[0]; print(f'+{s:#06x} D', ' '.join(f'{v:.6g}' for v in vals)); i=max(j,s+8); continue
        print(f'+{i:#06x} raw', ' '.join(x[i:j].hex() for x in ds)); i=j
    else: i+=1
