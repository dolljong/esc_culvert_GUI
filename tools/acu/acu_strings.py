import sys; sys.stdout.reconfigure(encoding="utf-8")
import sys,struct
d=open(sys.argv[1],'rb').read()
i=0; out=[]
while i<len(d)-2:
    n=d[i]
    if 2<=n<255 and i+1+n<=len(d):
        s=d[i+1:i+1+n]
        try:
            t=s.decode('cp949')
            if all(c.isprintable() or c in '\r\n\t' for c in t) and sum(ch>=0x20 for ch in s)==n:
                out.append((i,t)); i+=1+n; continue
        except: pass
    i+=1
for o,t in out: print(f'{o:#08x} {t!r}')
