import sys,struct
for f in sys.argv[1:]:
    d=open(f,'rb').read(); p=0; found=0
    while True:
        p=d.find(b'\xff'*8,p)
        if p<0: break
        v=struct.unpack_from('<8d',d,p+8)
        if all(50<=x<=30000 and x%10==0 for x in v):
            # back look: station/length/skew before
            q=p-0xc4+0x4c  # rough
            pre=[struct.unpack_from('<d',d,p-0xc4+k)[0] for k in (0,0x10,0x18,0x20)]
            print(f, hex(p), 'sec=',v, 'pre=',[round(x,3) for x in pre]); found+=1
            if found>=2: break
        p+=1
