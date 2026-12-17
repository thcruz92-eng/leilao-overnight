"""
Checagem da fila do MIX para o v35 (24/09/2026).
Mostra que a vantagem da "fila nova" (votos + propensão de reversão) dependia de onde o
histórico da propensão começava: a pesquisa contava a partir do pregão 120 (27/06/2023);
o app usa todo o passado (desde 02/01/2023). Com todo o passado a fila nova empata com a da v34.
Entradas: pack3.pkl (réplica do motor, ver pesquisa_motor_v34.py) e panel_h.pkl (pesquisa_micro.py).
Resultados conferidos contra o motor JS do v35 (mesmas escolhas noite a noite).
"""
# ---------------------------------------------------------------- matriz de excesso
import pickle, time, numpy as np, pandas as pd
from pesquisa_motor_v34 import elegiveis_do_dia, MIN_ELEGIVEIS   # réplica do motor (engine.py)
pack=pickle.load(open('pack3.pkl','rb'))
ind=pack['ind']; N=pack['N']; K=pack['K']; tk=pack['tickers']; dates=pack['dates']
over=ind['over']; ibs=ind['ibs']
# matriz de excesso E[i,k] (noite i, resultado na abertura de i+1) para elegíveis
E=np.full((N,K),np.nan); ELIG=np.zeros((N,K),bool)
for i in range(N-1):
    el=elegiveis_do_dia(pack,i,40e6,1.0)
    if len(el)<MIN_ELEGIVEIS: continue
    y=over[i+1][el]; ok=np.isfinite(y)
    if not ok.any(): continue
    m=y[ok].mean()
    E[i,el]=y-m; ELIG[i,el]=True
IBS=ibs
mask=np.isfinite(E)&(IBS<=0.25)
print('casos IBS<=0.25 antes de 120:',mask[:120].sum(),' depois:',mask[120:].sum())

# ---------------------------------------------------------------- simulador de fila
N,K=E.shape
df=pd.read_pickle('panel_h.pkl')
C=df[df['votos']>=1][['i','k','ativo','votos','melhor_nota','cruzado','y','amplitude','data']].copy()
days=sorted(df['i'].unique())
AMP={i:g for i,g in df.groupby('i')['amplitude'].first().items()}
G={i:g for i,g in C.groupby('i')}
def propmat(I0=0, minn=10, clip=None, shrink=0, window=None, thr=0.25):
    X=E.copy()
    ok=np.isfinite(X)&(IBS<=thr)
    ok[:I0]=False
    if clip is not None: X=np.clip(X,-clip,clip)
    X=np.where(ok,X,0.0); c=ok.astype(float)
    if window is None:
        cs=np.cumsum(X,axis=0); cn=np.cumsum(c,axis=0)
    else:
        cs=np.cumsum(X,axis=0); cn=np.cumsum(c,axis=0)
        cs[window:]=cs[window:]-cs[:-window]; cn[window:]=cn[window:]-cn[:-window]
    # decisão em i usa noites j<=i-1
    S=np.vstack([np.zeros((1,K)),cs[:-1]]); Nn=np.vstack([np.zeros((1,K)),cn[:-1]])
    P=np.where(Nn>=minn, S/(Nn+shrink), np.nan)
    return P, Nn
def pctl(x): return x.rank(pct=True).fillna(0.5)
def run(P, peso=2.0, regime=None, K3=3, nr=True, modo='v35'):
    out={}; ontem=set()
    for i in days:
        c=G.get(i)
        if c is None or len(c)==0: ontem=set(); continue
        if modo=='v35':
            pr=pd.Series(P[i, c['k'].values], index=c.index)
            key=c['votos']+peso*pctl(pr)
            c=c.assign(_k=key, _t=c['melhor_nota'].fillna(0)).sort_values(['_k','_t'],ascending=False,kind='stable')
        else:
            c=c.assign(_k=c['cruzado']*1e6+c['votos']*1e3+c['melhor_nota'].fillna(0)).sort_values('_k',ascending=False,kind='stable')
        if nr: c=c[~c['k'].isin(ontem)]
        kk=(5 if AMP[i]>0.5 else 3) if regime else K3
        sel=c.head(kk); ontem=set(sel['k'])
        ys=sel['y'].dropna()
        if len(ys): out[i]=(ys.mean(),len(ys))
    s=pd.Series({i:v[0] for i,v in out.items()}); n=pd.Series({i:v[1] for i,v in out.items()})
    eq=s.cumsum(); dd=(eq-np.maximum.accumulate(np.r_[0,eq.values])[1:]).min()
    return s, n, dd
# ---------------------------------------------------------------- início do histórico (I0)
for reg in [False, True]:
    s,n,dd=run(None, modo='v34', regime=reg); print(f"v34 fila {'5/3' if reg else '3  '}: {s.mean()*100:.3f}% tombo {dd*100:.1f}%")
for I0 in [0,20,40,60,80,100,120]:
    P,_=propmat(I0=I0)
    r=[]
    for reg in [False,True]:
        s,n,dd=run(P, regime=reg); r.append(f"{s.mean()*100:.3f}% ({dd*100:.1f})")
    print(f"I0={I0:3d}: 3 papéis {r[0]} | 5/3 {r[1]}")

# ---------------------------------------------------------------- variações (janela, winsorização, encolhimento) × I0
VAR={
 'cum':dict(),
 'jan120':dict(window=120),
 'jan250':dict(window=250),
 'jan500':dict(window=500),
 'clip2':dict(clip=0.02),
 'clip3':dict(clip=0.03),
 'enc10':dict(shrink=10),
 'enc30':dict(shrink=30),
 'jan250+enc10':dict(window=250,shrink=10),
 'clip3+enc10':dict(clip=0.03,shrink=10),
}
t0=time.time()
res=[]
for nome,kw in VAR.items():
    linha=[nome]
    for reg in [False,True]:
        vals=[]
        for I0 in [0,40,80,120]:
            P,_=propmat(I0=I0,**kw); s,n,dd=run(P,regime=reg); vals.append((s.mean(),dd))
        m=[v[0] for v in vals]
        linha.append(f"{'5/3' if reg else '3'}: " + " ".join(f"{x*100:.3f}" for x in m) + f" | min {min(m)*100:.3f} média {np.mean(m)*100:.3f} amplitude {(max(m)-min(m))*100:.3f}")
    print(linha[0].ljust(14), linha[1], '||', linha[2], f"[{time.time()-t0:.0f}s]", flush=True)

# ---------------------------------------------------------------- 4 configurações com todo o passado + walk-forward
P0,_=propmat(I0=0)
cfgs={'v34_3':dict(P=None,modo='v34',regime=False),'v34_53':dict(P=None,modo='v34',regime=True),
      'nova_3':dict(P=P0,modo='v35',regime=False),'nova_53':dict(P=P0,modo='v35',regime=True)}
S={}; Nn={}
for k,c in cfgs.items():
    s,n,dd=run(c['P'],modo=c['modo'],regime=c['regime']); S[k]=s; Nn[k]=n
    rs=(s*n).sum()*1e4/len(s)
    ano=pd.Series({i:G[i]['data'].iat[0][:4] for i in s.index})
    down=pd.Series({i:AMP[i]>0.5 for i in s.index})
    print(f"{k:8s} {s.mean()*100:.3f}%/noite sh={s.mean()/s.std()*np.sqrt(252):.2f} tombo={dd*100:.1f}% R$/noite={rs:.0f} papeis={n.mean():.2f} | queda {s[down].mean()*100:.3f} ({down.sum()}) normal {s[~down].mean()*100:.3f} | "+" ".join(f"{a}:{s[ano==a].mean()*100:.3f}" for a in ['2023','2024','2025','2026']))
# walk-forward: a cada mês, escolhe a config com melhor média no passado (desde o início) e aplica no mês
df_=pd.DataFrame(S); mes=pd.Series({i:G[i]['data'].iat[0][:7] for i in df_.index})
meses=sorted(mes.unique())
for par in [('v34_3','nova_3'),('v34_53','nova_53'),('v34_53','nova_3'),tuple(cfgs)]:
    esc=[]; got=[]
    for j,m in enumerate(meses):
        if j<3: continue
        past=df_[mes<m][list(par)].mean()
        best=past.idxmax(); esc.append(best)
        got.append(df_.loc[mes==m,best])
    g=pd.concat(got)
    from collections import Counter
    print(par, 'escolhas:',dict(Counter(esc)), f'resultado WF {g.mean()*100:.3f}%', ' | no mesmo período:', ' '.join(f"{k} {df_.loc[g.index,k].mean()*100:.3f}" for k in par))
# nova_53 vs v34_53: diferença por semestre
d=(df_['nova_53']-df_['v34_53']); sem=pd.Series({i:(G[i]['data'].iat[0][:4]+('a' if int(G[i]['data'].iat[0][5:7])<=6 else 'b')) for i in df_.index})
print('nova_53 - v34_53 por semestre:', ' '.join(f"{k}:{v*100:+.3f}" for k,v in d.groupby(sem).mean().items()))
d=(df_['nova_3']-df_['v34_3'])
print('nova_3 - v34_3 por semestre:', ' '.join(f"{k}:{v*100:+.3f}" for k,v in d.groupby(sem).mean().items()))

# ---------------------------------------------------------------- peso × mínimo de casos, bootstrap em blocos
def tail(s):
    q=np.quantile(s,0.05); return s[s<=q].mean()
def bb_t(d, B=2000, L=20, seed=1):
    rng=np.random.default_rng(seed); v=d.values; n=len(v); nb=int(np.ceil(n/L)); ms=[]
    for _ in range(B):
        st=rng.integers(0,n-L+1,nb); idx=np.concatenate([np.arange(s,s+L) for s in st])[:n]; ms.append(v[idx].mean())
    ms=np.array(ms); return d.mean()/ms.std(), np.quantile(ms,[0.025,0.975])
sv34,_,dd34=run(None,modo='v34',regime=True)
print(f"v34_53: {sv34.mean()*100:.3f} tombo {dd34*100:.1f} cauda5% {tail(sv34)*100:.2f}")
for minn in [5,10,20]:
    for peso in [1,2,3]:
        P,_=propmat(I0=0,minn=minn)
        s,n,dd=run(P,peso=peso,regime=True)
        d=(s-sv34).dropna(); t,ci=bb_t(d)
        print(f"minn={minn:2d} peso={peso}: {s.mean()*100:.3f} tombo {dd*100:.1f} cauda5% {tail(s)*100:.2f} | dif {d.mean()*100:+.3f} t={t:.2f} IC[{ci[0]*100:+.3f};{ci[1]*100:+.3f}]", flush=True)
# 3 fixos
sv3,_,_=run(None,modo='v34',regime=False)
P,_=propmat(I0=0); s,n,dd=run(P,regime=False); d=(s-sv3).dropna(); t,ci=bb_t(d)
print(f"3 fixos, nova - v34: dif {d.mean()*100:+.3f} t={t:.2f} IC[{ci[0]*100:+.3f};{ci[1]*100:+.3f}]")
d=(sv34-sv3).dropna(); t,ci=bb_t(d); print(f"v34: 5/3 - 3: dif {d.mean()*100:+.3f} t={t:.2f}")
