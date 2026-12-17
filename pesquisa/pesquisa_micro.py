"""
Kit da análise micro (24/09/2026): painel papel × noite, histórico do papel (só passado) e simulador de fila do MIX.
Depende de pesquisa_motor_v34.py (engine/factors/newstrats/mixlab). Ordem: build_pack3 -> panel -> hist_feats -> sim.
Regra proposta: fila = votos + 2*pctl(h_rev) ; termômetro: 5 papéis se amplitude>0,5, senão 3 ; sem repetir.
"""

# ======================= build_pack3.py =======================
import pickle, time, numpy as np
import engine
from engine import *
from factors import add_new_factors
# emendas que faltam no app (renomeações com preço contínuo, conferidas na base)
EXTRA={"AXIA3":["ELET3"],"AXIA6":["ELET6"],"MOTV3":["CCRO3"],"NATU3":["NTCO3"],"ISAE4":["TRPL4"],"ALOS3":["ALSO3"]}
engine.ENCADEAMENTO.update(EXTRA)
t=time.time()
raw=load_base()
raw.pop('IBOV11',None)   # índice (abertura=máxima=mínima=fechamento), não é papel negociável
ds=build_dataset(raw,0.046)
pack=compute_indicadores(ds)
add_new_factors(pack)
ind=pack['ind']
with np.errstate(all='ignore'):
    ind['tpDist']=ind['C']/((ind['Hi']+ind['Lo']+ind['C'])/3)-1
pickle.dump(pack,open('pack3.pkl','wb'))
print('ok',round(time.time()-t,1),'s N',pack['N'],'K',pack['K'])

# ======================= panel.py =======================
import pickle, numpy as np, pandas as pd, datetime as dt, time
from engine import *
from newstrats import *
from mixlab import *
t0=time.time()
pack=pickle.load(open('pack3.pkl','rb')); P=pickle.load(open('res3.pkl','rb'))['picks']
dates=pack['dates']; N=pack['N']; K=pack['K']; ind=pack['ind']; tk=pack['tickers']
BASE8=['reversao','fundorange','premio','placar','panico','teto','elastico','tracao']
EST={e['id']:e for e in ESTRATEGIAS}
FEATS=['ibs','rsi14','rsi2','pos20','pos60','pctB','dma20','dma200','ret5','ret20','ovWin60','ovWin120','ovMean60','ovMean120',
 'ovApar20','ovLast','varDia','quedaDoTopo','intradia','intraMean20','tugWar','vwapDist','vwapDist3','volRel','sig20','zDia','rangePct',
 'rangeRel','idio','sombraInf','sombraSup','ret2','ret3','ret10','ret60','ret120','ret250','dist52h','dist52l','ovStd60','logLiq',
 'logPreco','ovSum5','intraSum5','liqTrend','streakQueda','beta60','tpDist']
# ---------- setores ----------
SET={}
def S(nome, lst):
    for t in lst.split(): SET[t]=nome
S('Bancos','ITUB4 ITUB3 BBDC4 BBDC3 BBAS3 SANB11 BPAC11 ITSA4 ITSA3 BPAN4 ABCB4 BRSR6 BMGB4 PINE4 BRBI11 BMEB4 SANB3 SANB4')
S('Financeiras e seguros','B3SA3 CIEL3 CASH3 BBSE3 CXSE3 PSSA3 IRBR3 WIZC3 WIZS3')
S('Petróleo e combustíveis','PETR4 PETR3 PRIO3 BRAV3 RECV3 ENAT3 CSAN3 UGPA3 VBBR3 RAIZ4')
S('Mineração e siderurgia','VALE3 CMIN3 BRAP4 CSNA3 GGBR4 GOAU4 USIM5 USIM3 CBAV3 FESA4')
S('Papel, celulose e química','SUZB3 KLBN11 KLBN3 KLBN4 BRKM5 UNIP6 DXCO3 EUCA4')
S('Energia elétrica','CMIG4 CMIG3 CPLE6 CPLE3 CPLE11 AXIA3 AXIA6 AXIA7 EQTL3 ENGI11 EGIE3 TAEE11 TAEE3 TAEE4 CPFE3 AURE3 AESB3 NEOE3 ENEV3 ISAE4 ENBR3 SRNA3 ALUP11 LIGT3')
S('Saneamento','SBSP3 CSMG3 SAPR11 SAPR3 SAPR4')
S('Varejo','MGLU3 LREN3 AZZA3 SOMA3 VIVA3 CEAB3 PETZ3 AUAU3 BHIA3 ALPA4 GUAR3 SBFG3 LJQQ3 AMER3 NATU3 CVCB3 ASAI3 CRFB3 PCAR3 GMAT3')
S('Saúde','RDOR3 HAPV3 FLRY3 HYPE3 ODPV3 ONCO3 RADL3 PGMN3 QUAL3 DASA3 MATD3 BLAU3 SAUD3')
S('Educação','COGN3 YDUQ3 ANIM3 SEER3 CSED3')
S('Imobiliário','CYRE3 CYRE4 MRVE3 DIRR3 CURY3 TEND3 EZTC3 JHSF3 GFSA3 PLPL3 EVEN3 MDNE3 LAVV3 HBOR3 TRIS3 MTRE3 MULT3 IGTI11 ALOS3 LOGG3')
S('Transporte e logística','RAIL3 MOTV3 ECOR3 STBP3 AZUL4 AZUL3 GOLL4 RENT3 RENT4 MOVI3 VAMO3 SIMH3 HBSA3 PORT3 JSLG3 TGMA3')
S('Bens industriais','WEGE3 EMBJ3 POMO4 POMO3 RAPT4 TUPY3 KEPL3 SHUL4 FRAS3 LEVE3 MYPK3 INTB3 RCSL4')
S('Agro, alimentos e bebidas','ABEV3 MBRF3 BRFS3 JBSS3 BEEF3 SLCE3 SMTO3 MDIA3 CAML3 AGRO3 SOJA3 TTEN3')
S('Telecom e tecnologia','VIVT3 TIMS3 TOTS3 LWSA3 POSI3')
S('Serviços','SMFT3 GGPS3 AMBP3 ORVR3')
MACRO={'Bancos':'Financeiras','Financeiras e seguros':'Financeiras','Petróleo e combustíveis':'Commodities','Mineração e siderurgia':'Commodities',
 'Papel, celulose e química':'Commodities','Agro, alimentos e bebidas':'Commodities','Energia elétrica':'Utilidades','Saneamento':'Utilidades'}
EXPORT=set('PETR4 PETR3 PRIO3 BRAV3 RECV3 ENAT3 RAIZ4 VALE3 CMIN3 BRAP4 CSNA3 GGBR4 GOAU4 USIM5 CBAV3 SUZB3 KLBN11 BRKM5 MBRF3 BRFS3 JBSS3 BEEF3 SLCE3 SMTO3 EMBJ3'.split())
# ---------- calendário ----------
d_obj=[dt.date.fromisoformat(x) for x in dates]
def third_friday(y,m):
    d=dt.date(y,m,1); fr=[d+dt.timedelta(days=j) for j in range(31) if (d+dt.timedelta(days=j)).month==m and (d+dt.timedelta(days=j)).weekday()==4]
    return fr[2]
dset=set(d_obj)
def prev_trading(d):
    while d not in dset and d>d_obj[0]: d-=dt.timedelta(days=1)
    return d
opt_exp=set(); fut_exp=set()
for y in range(2023,2027):
    for m in range(1,13):
        opt_exp.add(prev_trading(third_friday(y,m)))
        if m%2==0:
            # quarta-feira mais próxima do dia 15
            c=dt.date(y,m,15); ws=[c+dt.timedelta(days=j) for j in range(-3,4) if (c+dt.timedelta(days=j)).weekday()==2]
            w=ws[0]
            while w not in dset and w<dt.date(y,m,28): w+=dt.timedelta(days=1)
            fut_exp.add(w)
last_of_month={}
for d in d_obj: last_of_month[(d.year,d.month)]=d
month_end=set(last_of_month.values())
ibov_rebal=set(v for (y,m),v in last_of_month.items() if m in (4,8,12))
msci=set(v for (y,m),v in last_of_month.items() if m in (2,5,8,11))
# ---------- placar de TODAS as candidatas, por estratégia ----------
fat=sorted(set(f for s in BASE8 for f in EST[s]['pesos']))
rows=[]
ontem3=set(); ontem5=set()
univ_hist=[]
for i in range(120,N-1):
    eleg=elegiveis_do_dia(pack,i,40e6,1.0)
    if len(eleg)<MIN_ELEGIVEIS: ontem3=set(); ontem5=set(); continue
    pct=percentis_do_dia(pack,i,eleg,fat)
    y=ind['over'][i+1][eleg]
    ok=np.isfinite(y); ymean=y[ok].mean() if ok.any() else np.nan
    yr=np.full(len(eleg),np.nan)
    if ok.sum()>1:
        o=np.argsort(y[ok]); r=np.empty(ok.sum()); r[o]=(np.arange(ok.sum())+0.5)/ok.sum(); yr[ok]=r
    plac={}
    for s in BASE8:
        est=EST[s]; v=np.full(len(eleg),np.nan)
        if est.get('regime') and not (np.isfinite(pack['amplitude'][i]) and est['regime']({'amplitude':pack['amplitude'][i],'retMercado':pack['retMercado'][i]})):
            plac[s]=v; continue
        for jj,k in enumerate(eleg):
            if est.get('filtro'):
                x={f:ind[f][i][k] for f in ORIENTACAO if f in ind}
                try: okf=bool(est['filtro'](x))
                except Exception: okf=False
                if not okf: continue
            soma=0; peso=0; falta=False
            for f,w in est['pesos'].items():
                m=pct.get(f); val=m[k] if m is not None else np.nan
                if not np.isfinite(val): falta=True; break
                soma+=w*val; peso+=w
            if not falta: v[jj]=soma/peso
        plac[s]=v
    # votos (top-6 de cada) e fila do MIX
    votos={}
    for s in BASE8:
        for pos,(k,pl) in enumerate(P[s].get(i,[])[:6]):
            e=votos.setdefault(k,[0,set(),0.0,{}]); e[0]+=1; e[1].add(FAM[s]); e[2]=max(e[2],pl); e[3][s]=pos+1
    fila=sorted(votos.items(),key=lambda kv:(-('REV' in kv[1][1] and 'PER' in kv[1][1]),-kv[1][0],-kv[1][2]))
    posfila={k:p+1 for p,(k,_) in enumerate(fila)}
    valid=[k for k,_ in fila if ind['C'][i][k]>0 and ind['liq20'][i][k]>0]
    mix3=set(valid[:3]); mix5=set(valid[:5])
    nr3=[k for k in valid if k not in ontem3][:3]; nr5=[k for k in valid if k not in ontem5][:5]
    ontem3=set(nr3); ontem5=set(nr5)
    d=d_obj[i]; nxt=d_obj[i+1]
    cal={'dow':d.weekday(),'gapdias':(nxt-d).days,'mes':d.month,'fim_mes':int(d in month_end),'venc_opcoes':int(d in opt_exp),
         'venc_indice':int(d in fut_exp),'rebal_ibov':int(d in ibov_rebal),'rebal_msci':int(d in msci)}
    mkt={'amplitude':pack['amplitude'][i],'retMercado':pack['retMercado'][i],
         'mkt_ret5':np.nanmean(ind['ret5'][i][eleg]),'dispersao':np.nanstd(ind['varDia'][i][eleg]),'n_eleg':len(eleg)}
    for jj,k in enumerate(eleg):
        r={'i':i,'data':dates[i],'k':k,'ativo':tk[k],'y':y[jj],'y_ex':y[jj]-ymean,'y_rank':yr[jj]}
        for f in FEATS: r[f]=ind[f][i][k]
        for s in BASE8: r['nota_'+s]=plac[s][jj]; r['voto_'+s]=int(s in votos.get(k,[0,set(),0,{}])[3])
        e=votos.get(k)
        r['votos']=e[0] if e else 0; r['cruzado']=int(bool(e) and 'REV' in e[1] and 'PER' in e[1]); r['melhor_nota']=e[2] if e else np.nan
        r['pos_fila']=posfila.get(k,np.nan); r['mix3']=int(k in mix3); r['mix5']=int(k in mix5); r['mixnr3']=int(k in nr3); r['mixnr5']=int(k in nr5)
        r['setor']=SET.get(tk[k],'Outros'); r['macro']=MACRO.get(r['setor'],'Domésticas'); r['exportadora']=int(tk[k] in EXPORT)
        r.update(cal); r.update(mkt)
        rows.append(r)
df=pd.DataFrame(rows)
print('linhas',len(df),'dias',df['i'].nunique(),'papéis',df['k'].nunique(),'t',round(time.time()-t0,1))
# mercado: overnight médio do universo nas últimas 20 noites (só passado: noites j<=i-1)
u=df.groupby('i')['y'].mean()
u_tr=u.shift(1).rolling(20,min_periods=10).mean()
df['mkt_over20']=df['i'].map(u_tr)
df.to_pickle('panel.pkl')
print(df[['y','y_ex']].describe().T)
print(df['setor'].value_counts())

# ======================= hist_feats.py =======================
import pandas as pd, numpy as np
df=pd.read_pickle('panel.pkl').sort_values(['k','i']).reset_index(drop=True)
BASE8=['reversao','fundorange','premio','placar','panico','teto','elastico','tracao']
def hist(df, mask, val='y_ex', name='h', window=None, minn=1):
    z=df[val].where(mask)
    g=z.groupby(df['k'])
    if window is None:
        s=g.transform(lambda x: x.shift(1).fillna(0).cumsum()) if False else None
        cs=z.fillna(0).groupby(df['k']).cumsum()-z.fillna(0)          # soma das linhas ANTERIORES
        cn=z.notna().astype(int).groupby(df['k']).cumsum()-z.notna().astype(int)
    else:
        cs=z.groupby(df['k']).transform(lambda x: x.shift(1).rolling(window,min_periods=1).sum())
        cn=z.notna().astype(float).groupby(df['k']).transform(lambda x: x.shift(1).rolling(window,min_periods=1).sum())
    df[name]=np.where(cn>=minn, cs/np.where(cn>0,cn,1), np.nan)
    df[name+'_n']=cn
all_=df['y_ex'].notna()
hist(df, all_, name='h_all')
hist(df, all_, name='h_120', window=120)
hist(df, all_&(df['ibs']<=0.25), name='h_rev')          # como o papel reage depois de fechar no fundo do dia
hist(df, all_&(df['vwapDist']<=-0.005), name='h_vwap')  # depois de fechar abaixo do preço médio
hist(df, all_&(df['votos']>=1), name='h_voto')          # quando alguma estratégia apontou
hist(df, all_&(df['mix3']==1), name='h_mix')            # quando esteve no MIX (3)
hist(df, all_&(df['cruzado']==1), name='h_cruz')
hist(df, all_&(df['retMercado']<0), name='h_mktdn')     # em dia de queda do mercado
for s in BASE8: hist(df, all_&(df['voto_'+s]==1), name='h_'+s)
# o mesmo em retorno bruto (não em excesso), para leitura
hist(df, df['y'].notna()&(df['mix3']==1), val='y', name='hy_mix')
df=df.sort_values(['i','k']).reset_index(drop=True)
df.to_pickle('panel_h.pkl')
print(df[['h_all','h_120','h_rev','h_vwap','h_voto','h_mix','h_cruz','h_mktdn']].describe().T[['count','mean','std']])

# ======================= sim.py =======================
import pandas as pd, numpy as np
df=pd.read_pickle('panel_h.pkl')
df['per']=np.where(df['data']<'2025-01-01','A','B')
days=sorted(df['i'].unique())
G={i:g for i,g in df.groupby('i')}
def run(key, K=3, cand=lambda g: g[g['votos']>=1], nr=True, regime=None, filt=None):
    """key(g)-> série de prioridade (maior = melhor). regime(g)-> K do dia."""
    out={}; ontem=set(); picks={}
    for i in days:
        g=G[i]; c=cand(g)
        if filt is not None: c=c[filt(c)]
        if len(c)==0: ontem=set(); continue
        c=c.assign(_k=key(c)).sort_values('_k',ascending=False,kind='stable')
        if nr: c=c[~c['k'].isin(ontem)]
        kk=regime(g) if regime else K
        sel=c.head(kk)
        ontem=set(sel['k']); picks[i]=list(sel['ativo'])
        ys=sel['y'].dropna()
        if len(ys): out[i]=(ys.mean(),len(ys))
    return out,picks
def resumo(out,nome):
    s=pd.Series({i:v[0] for i,v in out.items()}); n=pd.Series({i:v[1] for i,v in out.items()})
    per=pd.Series({i:G[i]['per'].iat[0] for i in s.index}); ano=pd.Series({i:G[i]['data'].iat[0][:4] for i in s.index})
    eq=s.cumsum(); dd=(eq-np.maximum.accumulate(np.r_[0,eq.values])[1:]).min()
    rs=(s*n).sum()*1e4/len(s)
    r=f"{nome:46s} {s.mean()*100:6.3f}%/noite sh={s.mean()/s.std()*np.sqrt(252):4.2f} tombo={dd*100:5.1f}% R$/noite={rs:4.0f} | A {s[per=='A'].mean()*100:.3f} B {s[per=='B'].mean()*100:.3f} |"
    for a in ['2023','2024','2025','2026']: r+=f" {a}:{s[ano==a].mean()*100:.3f}"
    print(r); return s
def pctl(x):  # percentil dentro das candidatas do dia, NaN -> 0,5
    return x.rank(pct=True).fillna(0.5)
base_key=lambda c: c['cruzado']*1e6+c['votos']*1e3+c['melhor_nota'].fillna(0)
