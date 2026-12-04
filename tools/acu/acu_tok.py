import sys,struct,math
sys.stdout.reconfigure(encoding='utf-8')
d=open(sys.argv[1],'rb').read()
a=int(sys.argv[2],0); b=int(sys.argv[3],0)
def nice(x):
    if x==0: return True
    if not math.isfinite(x) or not (1e-4<=abs(x)<=1e9): return False
    for k in range(0,5):
        y=x*10**k
        if abs(y-round(y))<1e-6*max(1,abs(y)): return True
    return False
def sval(p):
    n=d[p]
    if 1<=n<200 and p+1+n<=len(d):
        s=d[p+1:p+1+n]
        if all(c>=0x20 for c in s):
            try: return s.decode('cp949'),n+1
            except: pass
    return None
p=a; line=[]
while p<b:
    if p+8<=len(d):
        x=struct.unpack_from('<d',d,p)[0]
        if x!=0 and nice(x) and d[p+7] in range(0x3e,0x42) or d[p+7] in range(0xbe,0xc2) and x!=0 and nice(x):
            line.append(f'D{p:x}={x:g}'); p+=8; continue
    s=sval(p)
    if s and len(s[0])>=2: line.append(f'S{p:x}="{s[0]}"'); p+=s[1]; continue
    if d[p:p+8]==b'\0'*8: line.append(f'Z8'); p+=8; continue
    if p+4<=len(d):
        i=struct.unpack_from('<i',d,p)[0]
        if 0<abs(i)<100000 and d[p+3]==0 or i==-1: line.append(f'I{p:x}={i}'); p+=4; continue
    line.append(f'b{d[p]:02x}'); p+=1
out=' '.join(line)
import textwrap; print('\n'.join(textwrap.wrap(out,200)))
