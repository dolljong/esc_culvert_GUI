import sys,struct
d=open(sys.argv[1],'rb').read()
for v in sys.argv[2:]:
    x=float(v); hits=[]
    for fmt,sz in (('<d',8),('<f',4)):
        b=struct.pack(fmt,x); i=d.find(b)
        while i>=0: hits.append((fmt[1],i)); i=d.find(b,i+1)
    if x==int(x) and abs(x)<2**31:
        b=struct.pack('<i',int(x)); i=d.find(b); c=0
        while i>=0 and c<5: hits.append(('i',i)); i=d.find(b,i+1); c+=1
    print(v, len(hits), [f'{t}:{o:#x}' for t,o in hits[:12]])
