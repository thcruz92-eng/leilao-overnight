"""
Kit de pesquisa do Leilão Overnight (24/09/2026) — réplica em Python do motor do app v34.
Conferida contra o código do app rodando em Node: mesmas noites, papéis e retornos nas 11 carteiras.
Uso: raw=load_base(caminho_base_b3.json); ds=build_dataset(raw,0.046); pack=compute_indicadores(ds);
     add_new_factors(pack); res=run_scoring(pack, ESTRATEGIAS, 40, 1.0, 6, 3); d,_=mix_series(pack,res["picks"],ids,3,nr=True)
Arquivos originais: engine.py, factors.py, newstrats.py, mixlab.py (concatenados abaixo).
"""

# ======================= engine.py =======================
"""
Réplica em Python do motor do app Leilão Overnight (v34), para pesquisa.
Mesma semântica do JS: calendário global, detector de furo, filtro de evento
societário, emenda de tickers, liquidez de 20 pregões com poda de 10% do topo,
percentis cross-section, placar ponderado, filtros, regime, MIX/Consenso/MIX-NR.
Toda decisão do dia i usa só dados até o fechamento de i; o retorno realizado é
over[i+1] = abertura(i+1)/fech(i) - 1 - taxa.
"""
import json, math
import numpy as np

LIMITE_GAP = 0.20
LIMITE_GAP_COM_NIVEL = 0.12
ENCADEAMENTO = {"EMBJ3": ["EMBR3"], "BRAV3": ["RRRP3"], "AZZA3": ["ARZZ3"],
                "MBRF3": ["MRFG3"], "BHIA3": ["VIIA3"]}


def _mediana_fech(arr_f, ini, fim):
    v = [x for x in arr_f[max(0, ini):min(len(arr_f) - 1, fim) + 1] if x > 0]
    if len(v) < 3:
        return float("nan")
    v.sort()
    return v[len(v) // 2]


def calcular_overnight(rows, pos, fee):
    """rows: lista de dicts ordenada por ts. Devolve listas over/varDia (None p/ descartado)."""
    n = len(rows)
    over = [None] * n
    vd = [None] * n
    fech = [r["C"] for r in rows]
    eventos = []
    for i in range(1, n):
        row, prev = rows[i], rows[i - 1]
        saltos = pos[row["ts"]] - pos[prev["ts"]]
        if saltos != 1 or not (prev["C"] > 0) or not (row["O"] > 0):
            continue
        g = row["O"] / prev["C"] - 1 - fee
        v = row["C"] / prev["C"] - 1
        a = abs(g)
        cont = a > LIMITE_GAP
        if not cont and a > LIMITE_GAP_COM_NIVEL:
            antes = _mediana_fech(fech, i - 5, i - 1)
            depois = _mediana_fech(fech, i, i + 4)
            rn = depois / antes if antes > 0 else float("nan")
            cont = math.isfinite(rn) and abs(rn / (1 + g) - 1) < 0.15
        if cont:
            eventos.append((row["ts"], g))
            continue
        over[i] = g
        vd[i] = v
    return over, vd, eventos


def load_base(path="/home/claude/work/base_b3.json"):
    d = json.load(open(path))
    campos = d["campos"]
    ix = {c: i for i, c in enumerate(campos)}
    raw = {}
    for tk, linhas in d["dados"].items():
        rows = []
        for l in linhas:
            rows.append({"ts": l[ix["iso"]], "O": l[ix["abertura"]], "H": l[ix["maxima"]],
                         "L": l[ix["minima"]], "C": l[ix["fechamento"]], "V": l[ix["volume"]],
                         "Q": l[ix["quantidade"]]})
        rows.sort(key=lambda r: r["ts"])
        raw[tk] = rows
    return raw


def build_dataset(raw, fee_pct=0.046, encadear=True):
    fee = fee_pct / 100
    dates = sorted({r["ts"] for rows in raw.values() for r in rows})
    pos = {t: i for i, t in enumerate(dates)}
    tickers = list(raw.keys())  # ordem do JSON (alfabética)
    series = {}
    for tk in tickers:
        rows = raw[tk]
        over, vd, ev = calcular_overnight(rows, pos, fee)
        series[tk] = (rows, over, vd)
    if encadear:
        for suc, ants in ENCADEAMENTO.items():
            if suc not in raw:
                continue
            partes = []
            emendou = False
            for a in ants:
                if a in raw and raw[a]:
                    partes.extend(raw[a]); emendou = True
            if not emendou:
                continue
            partes.extend(raw[suc])
            m = {}
            for r in partes:
                m[r["ts"]] = r
            rows = sorted(m.values(), key=lambda r: r["ts"])
            over, vd, ev = calcular_overnight(rows, pos, fee)
            series[suc] = (rows, over, vd)
            for a in ants:
                series.pop(a, None)
    tickers = [t for t in tickers if t in series]
    N, K = len(dates), len(tickers)
    M = {k: np.full((N, K), np.nan) for k in ["O", "H", "L", "C", "V", "Q", "over", "varDia", "ibs"]}
    for j, tk in enumerate(tickers):
        rows, over, vd = series[tk]
        for r, o, v in zip(rows, over, vd):
            i = pos[r["ts"]]
            M["C"][i, j] = r["C"]; M["H"][i, j] = r["H"]; M["L"][i, j] = r["L"]
            M["V"][i, j] = r["V"]; M["Q"][i, j] = r["Q"] if r["Q"] is not None else np.nan
            if r["O"] > 0:
                M["O"][i, j] = r["O"]
            if o is not None:
                M["over"][i, j] = o
            if v is not None:
                M["varDia"][i, j] = v
            rng = r["H"] - r["L"]
            M["ibs"][i, j] = (r["C"] - r["L"]) / rng if rng > 0 else 0.5
    return {"dates": dates, "tickers": tickers, "N": N, "K": K, "fee": fee, **M}


# ---------------- janelas móveis com NaN ----------------
def rolling_sum_count(A, w):
    X = np.where(np.isnan(A), 0.0, A)
    Cn = (~np.isnan(A)).astype(float)
    cs = np.cumsum(np.vstack([np.zeros((1, A.shape[1])), X]), axis=0)
    cc = np.cumsum(np.vstack([np.zeros((1, A.shape[1])), Cn]), axis=0)
    N = A.shape[0]
    idx = np.arange(N)
    lo = np.maximum(0, idx - w + 1)
    s = cs[idx + 1] - cs[lo]
    c = cc[idx + 1] - cc[lo]
    return s, c


def media_movel(A, w, minn=None):
    s, c = rolling_sum_count(A, w)
    if minn is None:
        minn = max(3, w / 2)
    out = np.where(c >= minn, s / np.where(c > 0, c, 1), np.nan)
    return out


def taxa_acerto(A, w):
    P = np.where(np.isnan(A), np.nan, (A > 0).astype(float))
    s, c = rolling_sum_count(P, w)
    return np.where(c >= max(3, w / 2), s / np.where(c > 0, c, 1), np.nan)


def rolling_std(A, w, minn):
    s, c = rolling_sum_count(A, w)
    s2, _ = rolling_sum_count(A * A, w)
    m = s / np.where(c > 0, c, 1)
    var = (s2 - c * m * m) / np.where(c > 1, c - 1, 1)
    return np.where(c >= minn, np.sqrt(np.maximum(var, 0)), np.nan)


def media_aparada_vals(v, pct=0.10):
    n = len(v)
    if n == 0:
        return None
    if n < 5:
        return sum(v) / n
    o = sorted(v)
    k = int(math.floor(n * pct))
    if k == 0:
        k = 1
    if n - 2 * k < 1:
        k = (n - 1) // 2
    mi = o[k:n - k]
    return sum(mi) / len(mi)


def janela_aparada(A, w):
    N, K = A.shape
    out = np.full((N, K), np.nan)
    minn = max(6, w / 2)
    for i in range(N):
        W = A[max(0, i - w + 1):i + 1]
        cnt = (~np.isnan(W)).sum(0)
        ok = np.where(cnt >= minn)[0]
        for j in ok:
            v = W[:, j][~np.isnan(W[:, j])]
            out[i, j] = media_aparada_vals(list(v), 0.10)
    return out


def serie_liquidez(V, janela=20, poda=0.10):
    N, K = V.shape
    out = np.full((N, K), np.nan)
    for i in range(N):
        W = V[max(0, i - janela + 1):i + 1]
        cnt = (~np.isnan(W)).sum(0)
        Ws = np.sort(W, axis=0)  # NaN vão para o fim
        for j in np.where(cnt >= max(3, janela / 2))[0]:
            n = int(cnt[j])
            corta = min(n - 1, max(1, int(math.floor(n * poda))))
            out[i, j] = Ws[:n - corta, j].mean()
    return out


def rsi_wilder(C, n):
    N, K = C.shape
    out = np.full((N, K), np.nan)
    au = np.full(K, np.nan); ad = np.full(K, np.nan); cont = np.zeros(K)
    for i in range(1, N):
        valid = ~np.isnan(C[i]) & ~np.isnan(C[i - 1])
        if not valid.any():
            continue
        d = np.where(valid, C[i] - C[i - 1], 0.0)
        up = np.where(d > 0, d, 0.0); dn = np.where(d < 0, -d, 0.0)
        first = valid & np.isnan(au)
        rest = valid & ~np.isnan(au)
        au = np.where(first, up, au); ad = np.where(first, dn, ad); cont = np.where(first, 1, cont)
        au = np.where(rest, (au * (n - 1) + up) / n, au)
        ad = np.where(rest, (ad * (n - 1) + dn) / n, ad)
        cont = np.where(rest, cont + 1, cont)
        m = valid & (cont >= n)
        with np.errstate(divide="ignore", invalid="ignore"):
            val = np.where(ad > 0, 100 - 100 / (1 + au / np.where(ad > 0, ad, 1)), 100.0)
        out[i] = np.where(m, val, np.nan)
    return out


def posicao_no_range(Hi, Lo, C, w):
    N, K = C.shape
    out = np.full((N, K), np.nan)
    for i in range(N):
        H = Hi[max(0, i - w + 1):i + 1]; L = Lo[max(0, i - w + 1):i + 1]
        n = (~np.isnan(H)).sum(0)
        with np.errstate(all="ignore"):
            hi = np.nanmax(np.where(np.isnan(H), -np.inf, H), axis=0)
            lo = np.nanmin(np.where(np.isnan(H), np.inf, L), axis=0)
            ok = (n >= max(5, w / 2)) & (hi > lo) & ~np.isnan(C[i])
            out[i] = np.where(ok, (C[i] - lo) / (hi - lo), np.nan)
    return out


def bollinger_pctb(C, w, k):
    s, c = rolling_sum_count(C, w)
    s2, _ = rolling_sum_count(C * C, w)
    m = s / np.where(c > 0, c, 1)
    var = (s2 - c * m * m) / np.where(c > 1, c - 1, 1)
    dp = np.sqrt(np.maximum(var, 0))
    ok = (c >= max(5, w / 2)) & ~np.isnan(C) & (dp > 0)
    with np.errstate(all="ignore"):
        return np.where(ok, (C - (m - k * dp)) / (2 * k * dp), np.nan)


def distancia_media(C, w):
    m = media_movel(C, w)
    with np.errstate(all="ignore"):
        return np.where((m > 0) & ~np.isnan(C), C / m - 1, np.nan)


def retorno_janela(C, w):
    out = np.full(C.shape, np.nan)
    with np.errstate(all="ignore"):
        out[w:] = np.where(C[:-w] > 0, C[w:] / C[:-w] - 1, np.nan)
    return out


def mediana_janela_col(col, ini, fim):
    v = col[max(0, ini):min(len(col) - 1, fim) + 1]
    v = v[~np.isnan(v)]
    if len(v) < 3:
        return np.nan
    v = np.sort(v)
    return v[len(v) // 2]


def compute_indicadores(ds):
    N, K = ds["N"], ds["K"]
    C, O, Hi, Lo, V = ds["C"], ds["O"], ds["H"], ds["L"], ds["V"]
    over = ds["over"].copy(); varDia = ds["varDia"].copy(); ibs = ds["ibs"].copy()
    # segundo filtro de evento (igual ao computeIndicadores)
    idx = np.argwhere(np.abs(np.nan_to_num(over, nan=0.0)) > 0.12)
    for i, j in idx:
        if i < 1:
            continue
        antes = mediana_janela_col(C[:, j], i - 5, i - 1)
        depois = mediana_janela_col(C[:, j], i, i + 4)
        rn = depois / antes if antes > 0 else np.nan
        ev = np.isfinite(rn) and abs(rn / (1 + over[i, j]) - 1) < 0.15
        if ev or abs(over[i, j]) > 0.20:
            over[i, j] = np.nan; varDia[i, j] = np.nan
    with np.errstate(all="ignore"):
        qTopo = np.where((Hi > 0) & ~np.isnan(C), C / Hi - 1, np.nan)
        intra = np.where((O > 0) & ~np.isnan(C), C / O - 1, np.nan)
    intraM20 = media_movel(intra, 20)
    ovM60 = media_movel(over, 60)
    tug = ovM60 - intraM20
    ind = {
        "C": C, "A": O, "Hi": Hi, "Lo": Lo, "V": V, "Q": ds["Q"], "over": over, "varDia": varDia, "ibs": ibs,
        "quedaDoTopo": qTopo, "intradia": intra, "intraMean20": intraM20, "tugWar": tug,
        "ret20": retorno_janela(C, 20), "rsi14": rsi_wilder(C, 14), "rsi2": rsi_wilder(C, 2),
        "pos20": posicao_no_range(Hi, Lo, C, 20), "pos60": posicao_no_range(Hi, Lo, C, 60),
        "pctB": bollinger_pctb(C, 20, 2), "dma20": distancia_media(C, 20), "dma200": distancia_media(C, 200),
        "ret5": retorno_janela(C, 5), "liq20": serie_liquidez(V, 20),
        "ovWin60": taxa_acerto(over, 60), "ovWin120": taxa_acerto(over, 120),
        "ovMean60": ovM60, "ovMean120": media_movel(over, 120), "ovApar20": janela_aparada(over, 20),
        "ovLast": over,
    }
    liq = ind["liq20"]
    amp = np.full(N, np.nan); retm = np.full(N, np.nan)
    for i in range(N):
        m = (liq[i] > 5e6) & ~np.isnan(varDia[i])
        n = m.sum()
        if n >= 20:
            v = varDia[i][m]
            amp[i] = (v < 0).sum() / n; retm[i] = v.mean()
    return {"ind": ind, "dates": ds["dates"], "tickers": ds["tickers"], "N": N, "K": K,
            "amplitude": amp, "retMercado": retm}


ORIENTACAO = {
    "ibs": -1, "rsi14": -1, "rsi2": -1, "pos20": -1, "pos60": -1,
    "dma20": -1, "dma200": -1, "pctB": -1, "ret5": -1,
    "ovWin60": +1, "ovWin120": +1, "ovMean60": +1, "ovMean120": +1, "ovLast": +1,
    "ovApar20": +1, "varDia": -1,
    "quedaDoTopo": -1, "intradia": -1, "intraMean20": -1, "ret20": -1, "tugWar": +1,
}

ESTRATEGIAS = [
    {"id": "reversao", "familia": "REV", "pesos": {"ibs": 2, "rsi14": 1, "pos20": 1},
     "filtro": lambda x: x["ibs"] <= 0.20 and x["rsi14"] < 45},
    {"id": "fundorange", "familia": "REV", "pesos": {"pos60": 2, "ibs": 1, "dma20": 1},
     "filtro": lambda x: x["pos60"] < 0.30 and x["ibs"] < 0.40},
    {"id": "premio", "familia": "PER", "pesos": {"ovWin120": 1, "ovMean120": 1, "ovWin60": 1},
     "filtro": lambda x: x["ovWin120"] > 0.50},
    {"id": "placar", "familia": "MIX", "pesos": {"ibs": 1, "pos60": 1, "rsi14": 1, "ovWin120": 1, "ovMean120": 1, "ovLast": 1},
     "filtro": None},
    {"id": "panico", "familia": "REV", "pesos": {"ibs": 2, "pos60": 1, "rsi14": 1}, "filtro": None,
     "regime": lambda m: m["amplitude"] > 0.60},
    {"id": "teto", "familia": "REV", "pesos": {"quedaDoTopo": 2, "ibs": 1, "pos20": 1}, "filtro": None},
    {"id": "elastico", "familia": "LNG", "pesos": {"dma200": 2, "ret20": 1, "ibs": 1},
     "filtro": lambda x: x["dma200"] < -0.05},
    {"id": "tracao", "familia": "PER", "pesos": {"tugWar": 2, "ovWin60": 1, "intraMean20": 1},
     "filtro": lambda x: x["tugWar"] > 0},
]


# ---------------- motor de placar ----------------
MIN_ELEGIVEIS = 8


def elegiveis_do_dia(pack, i, minVol, precoMin):
    ind = pack["ind"]
    m = (ind["liq20"][i] >= minVol) & (ind["C"][i] >= precoMin)
    return np.where(m)[0]


def percentis_do_dia(pack, i, eleg, fatores, orient=None):
    orient = orient or ORIENTACAO
    out = {}
    ind = pack["ind"]
    for f in fatores:
        s = orient.get(f, 1)
        v = ind[f][i][eleg] * s
        fin = np.isfinite(v)
        if fin.sum() < 10:
            out[f] = None
            continue
        ks = eleg[fin]; vals = v[fin]
        order = np.argsort(vals, kind="stable")
        r = np.empty(len(vals)); r[order] = (np.arange(len(vals)) + 0.5) / len(vals)
        arr = np.full(pack["K"], np.nan); arr[ks] = r
        out[f] = arr
    return out


def escolhas_do_dia(pack, i, est, pct, eleg, topN, xcache=None):
    if est.get("regime"):
        m = {"amplitude": pack["amplitude"][i], "retMercado": pack["retMercado"][i]}
        if not np.isfinite(m["amplitude"]) or not est["regime"](m):
            return []
    ind = pack["ind"]
    pesos = est["pesos"]
    cand = []
    filtro = est.get("filtro")
    for k in eleg:
        if filtro is not None:
            x = xcache[k] if xcache is not None else {f: ind[f][i][k] for f in ORIENTACAO}
            try:
                ok = bool(filtro(x))
            except Exception:
                ok = False
            if not ok:
                continue
        soma = 0.0; peso = 0.0; faltou = False
        for f, w in pesos.items():
            m = pct.get(f)
            v = m[k] if m is not None else np.nan
            if not np.isfinite(v):
                faltou = True; break
            soma += w * v; peso += w
        if faltou or peso == 0:
            continue
        cand.append((k, soma / peso))
    cand.sort(key=lambda c: -c[1])
    return cand[:topN]


def montar_mix(votos, i, pack, mixMax, excluir=None, familiasCruz=("REV", "PER")):
    ind = pack["ind"]
    cands = []
    for k, e in votos.items():
        cands.append({"k": k, "n": e["n"], "cruzado": int(familiasCruz[0] in e["fam"] and familiasCruz[1] in e["fam"]),
                      "mp": e["mp"]})
    cands.sort(key=lambda c: (-c["cruzado"], -c["n"], -c["mp"]))
    cart = []; pulados = []
    for c in cands:
        if len(cart) >= mixMax:
            break
        if not (ind["C"][i][c["k"]] > 0) or not (ind["liq20"][i][c["k"]] > 0):
            continue
        if excluir and c["k"] in excluir:
            pulados.append(c["k"]); continue
        cart.append(c)
    return cart, pulados


def run_scoring(pack, estrategias, minVolMM=40, precoMin=1.0, topN=6, mixMax=3, iIni=120, iFim=None,
                com_mix=True, fatores_extra=()):
    """Roda as estratégias e devolve, por dia, as escolhas (k, placar) de cada uma,
    e as carteiras MIX / MIX-NR / Consenso. Retornos são calculados depois."""
    N = pack["N"]
    if iFim is None:
        iFim = N - 2
    minVol = minVolMM * 1e6
    fatores = sorted(set(f for e in estrategias for f in e["pesos"]) | set(fatores_extra))
    ind = pack["ind"]
    picks = {e["id"]: {} for e in estrategias}
    mix = {}; mix_nr = {}; consenso = {}
    ontem_nr = []
    usa_filtro = any(e.get("filtro") for e in estrategias)
    filtro_keys = list(ORIENTACAO.keys()) + [f for f in fatores if f not in ORIENTACAO]
    for i in range(iIni, iFim + 1):
        eleg = elegiveis_do_dia(pack, i, minVol, precoMin)
        if len(eleg) < MIN_ELEGIVEIS:
            ontem_nr = []
            continue
        pct = percentis_do_dia(pack, i, eleg, fatores)
        xcache = None
        if usa_filtro:
            xcache = {k: {f: ind[f][i][k] for f in filtro_keys if f in ind} for k in eleg}
        votos = {}
        for est in estrategias:
            esc = escolhas_do_dia(pack, i, est, pct, eleg, topN, xcache)
            picks[est["id"]][i] = esc
            for k, pl in esc:
                e = votos.get(k)
                if e is None:
                    e = {"n": 0, "fam": set(), "mp": 0.0}; votos[k] = e
                e["n"] += 1; e["fam"].add(est["familia"])
                if pl > e["mp"]:
                    e["mp"] = pl
        if com_mix:
            if votos:
                cart, _ = montar_mix(votos, i, pack, mixMax)
                mix[i] = [c["k"] for c in cart]
            cartnr, pul = montar_mix(votos, i, pack, mixMax, excluir=set(ontem_nr)) if votos else ([], [])
            mix_nr[i] = [c["k"] for c in cartnr]
            ontem_nr = mix_nr[i]
            cruz = [(k, e) for k, e in votos.items() if "REV" in e["fam"] and "PER" in e["fam"]]
            cruz.sort(key=lambda t: -t[1]["n"])
            consenso[i] = [k for k, _ in cruz[:topN]]
    return {"picks": picks, "mix": mix, "mix_nr": mix_nr, "consenso": consenso}


def realizar(pack, carteiras):
    """carteiras: dict i -> lista de k. Devolve dict i -> (ret, n, [k realizados])."""
    over = pack["ind"]["over"]
    out = {}
    for i, ks in carteiras.items():
        if not ks:
            continue
        rs = [over[i + 1][k] for k in ks]
        rs = [(k, r) for k, r in zip(ks, rs) if np.isfinite(r)]
        if not rs:
            continue
        out[i] = (sum(r for _, r in rs) / len(rs), len(rs), [k for k, _ in rs])
    return out


def stats(daily, N_poss=None, pack=None, ini=None, fim=None):
    items = sorted((i, v) for i, v in daily.items() if (ini is None or i >= ini) and (fim is None or i <= fim))
    r = np.array([v[0] if isinstance(v, tuple) else v for _, v in items])
    if len(r) == 0:
        return None
    eq = np.cumsum(r); peak = np.maximum.accumulate(np.concatenate([[0], eq]))[1:]
    mdd = (eq - peak).min()
    dp = r.std(ddof=1) if len(r) > 1 else 0
    return {"n": len(r), "media": r.mean(), "dp": dp, "total": r.sum(), "mdd": min(mdd, 0),
            "sharpe": r.mean() / dp * math.sqrt(252) if dp > 0 else float("nan"),
            "acerto": (r > 0).mean()}

# ======================= factors.py =======================
import numpy as np, math

def rolling_max(A, w):
    N,K=A.shape; out=np.full((N,K),np.nan)
    for i in range(N):
        W=A[max(0,i-w+1):i+1]
        with np.errstate(all='ignore'):
            m=np.nanmax(np.where(np.isnan(W),-np.inf,W),axis=0)
        cnt=(~np.isnan(W)).sum(0)
        out[i]=np.where(cnt>=max(5,w/2),m,np.nan)
    return out
def rolling_min(A,w):
    return -rolling_max(-A,w)

def add_new_factors(pack):
    ind=pack['ind']; N,K=pack['N'],pack['K']
    C,O,H,L,V,Q=ind['C'],ind['A'],ind['Hi'],ind['Lo'],ind['V'],ind['Q']
    over=ind['over']; vd=ind['varDia']
    with np.errstate(all='ignore'):
        vwap=np.where(Q>0, V/Q, np.nan)
        # sanity: vwap deve ficar entre mínima e máxima
        vwap=np.where((vwap>=L*0.98)&(vwap<=H*1.02), vwap, np.nan)
        ind['vwapDist']=C/vwap-1
        liq=ind['liq20']
        liq_prev=np.vstack([np.full((1,K),np.nan), liq[:-1]])
        ind['volRel']=V/liq_prev
        sig20=rolling_std(vd,20,10)
        ind['sig20']=sig20
        ind['zDia']=vd/sig20
        rng=(H-L)/C
        ind['rangePct']=rng
        ind['rangeRel']=rng/media_movel(rng,20)
        ind['idio']=vd-pack['retMercado'][:,None]
        body_lo=np.minimum(O,C); body_hi=np.maximum(O,C)
        hl=H-L
        ind['sombraInf']=np.where(hl>0,(body_lo-L)/hl,np.nan)
        ind['sombraSup']=np.where(hl>0,(H-body_hi)/hl,np.nan)
        ind['ret1']=vd
        ind['ret2']=retorno_janela(C,2); ind['ret3']=retorno_janela(C,3); ind['ret10']=retorno_janela(C,10)
        ind['ret60']=retorno_janela(C,60); ind['ret120']=retorno_janela(C,120); ind['ret250']=retorno_janela(C,250)
        ind['dist52h']=C/rolling_max(H,250)-1
        ind['dist52l']=C/rolling_min(L,250)-1
        ind['ovStd60']=rolling_std(over,60,30)
        ind['logLiq']=np.log(liq)
        ind['logPreco']=np.log(C)
        s5,c5=rolling_sum_count(over,5); ind['ovSum5']=np.where(c5>=3,s5,np.nan)
        si,ci=rolling_sum_count(ind['intradia'],5); ind['intraSum5']=np.where(ci>=3,si,np.nan)
        ind['liqTrend']=liq/serie_liquidez(V,60)
        # sequência de quedas (fechamentos consecutivos em queda)
        st=np.zeros((N,K))
        for i in range(1,N):
            down=vd[i]<0
            st[i]=np.where(down, st[i-1]+1, 0)
            st[i]=np.where(np.isnan(vd[i]),0,st[i])
        ind['streakQueda']=st
        # gap de hoje x intradia de hoje (gap que foi devolvido)
        ind['gapFade']=ind['ovLast']+0  # placeholder
        # beta 60d vs mercado (média dos líquidos)
        rm=pack['retMercado']
        beta=np.full((N,K),np.nan)
        for i in range(60,N):
            y=vd[i-59:i+1]; x=rm[i-59:i+1]
            ok=~np.isnan(y)&~np.isnan(x)[:,None]
            cnt=ok.sum(0)
            xm=np.where(ok,x[:,None],np.nan); ym=np.where(ok,y,np.nan)
            mx=np.nanmean(xm,0); my=np.nanmean(ym,0)
            cov=np.nansum((xm-mx)*(ym-my),0); var=np.nansum((xm-mx)**2,0)
            beta[i]=np.where((cnt>=40)&(var>0),cov/var,np.nan)
        ind['beta60']=beta
        # vwap dist média 3 dias
        s3,c3=rolling_sum_count(ind['vwapDist'],3); ind['vwapDist3']=np.where(c3>=2,s3/np.maximum(c3,1),np.nan)
        # queda do dia relativa à vol do overnight? skip
    return pack

# ======================= newstrats.py =======================
import numpy as np
ORIENTACAO.update({"vwapDist": -1, "vwapDist3": -1, "intraSum5": -1, "dist52l": -1, "dist52h": -1, "ret120": -1,
                   "ret60": -1, "sig20": +1, "ovStd60": +1, "beta60": +1, "sombraInf": -1, "zDia": -1, "idio": -1,
                   "ret3": -1, "ret10": -1, "streakQueda": +1, "tpDist": -1})
NOVAS = [
    # 1. Pressão de fechamento: fechou abaixo do preço médio (VWAP) do dia
    {"id": "vwap", "familia": "REV", "pesos": {"vwapDist": 2, "ibs": 1, "pos20": 1}, "filtro": None},
    # 2. Pressão de fechamento com filtro: só quem fechou abaixo do VWAP
    {"id": "vwap_f", "familia": "REV", "pesos": {"vwapDist": 2, "quedaDoTopo": 1, "pos20": 1},
     "filtro": lambda x: x["vwapDist"] < 0},
    # 3. Escorrega de dia: hábito de cair durante o pregão (lado de dentro do cabo de guerra)
    {"id": "escorrega", "familia": "PER", "pesos": {"intraMean20": 2, "intraSum5": 1, "ibs": 1}, "filtro": None},
    # 4. Fundo do ano: perto da mínima de 52 semanas e perdendo no semestre
    {"id": "fundoano", "familia": "LNG", "pesos": {"dist52l": 1, "ret120": 1, "ibs": 1}, "filtro": None},
    # 5. Reversão em papel volátil: IBS + VWAP ponderado por volatilidade alta
    {"id": "revvol", "familia": "REV", "pesos": {"vwapDist": 1, "ibs": 1, "sig20": 1}, "filtro": None},
]

# ======================= mixlab.py =======================
import numpy as np, pickle

FAM = {"reversao":"REV","fundorange":"REV","premio":"PER","placar":"MIX","panico":"REV","teto":"REV",
       "elastico":"LNG","tracao":"PER","vwap":"REV","vwap_f":"REV","escorrega":"PER","fundoano":"LNG","revvol":"REV"}

def mix_series(pack, picks, ids, mixMax=3, nr=True, topN=None, cruz=("REV","PER"), fam=None, iIni=120, iFim=None,
               modo="votos", hold=False):
    """Recria o MIX a partir das escolhas diárias já calculadas de cada estratégia.
    modo='votos'  -> fila do app (cruzado, nº de votos, melhor nota)
    modo='nota'   -> soma das notas (placar) de cada estratégia que apontou o papel
    nr=True       -> não repete o papel da carteira da noite anterior (regra real)
    """
    fam = fam or FAM
    N = pack["N"]; iFim = N-2 if iFim is None else iFim
    C = pack["ind"]["C"]; liq = pack["ind"]["liq20"]; over = pack["ind"]["over"]
    ontem = set(); out = {}; carts = {}
    for i in range(iIni, iFim+1):
        votos = {}
        tem_dia = False
        for s in ids:
            esc = picks[s].get(i)
            if esc is None: continue
            tem_dia = True
            lst = esc if topN is None else esc[:topN]
            for k, pl in lst:
                e = votos.get(k)
                if e is None:
                    e = [0, set(), 0.0, 0.0]; votos[k] = e
                e[0] += 1; e[1].add(fam[s]); e[3] += pl
                if pl > e[2]: e[2] = pl
        if not tem_dia:
            ontem = set(); continue
        if modo == "votos":
            cands = sorted(votos.items(), key=lambda kv: (-(cruz[0] in kv[1][1] and cruz[1] in kv[1][1]), -kv[1][0], -kv[1][2]))
        elif modo == "votos_sem_cruz":
            cands = sorted(votos.items(), key=lambda kv: (-kv[1][0], -kv[1][2]))
        else:  # nota
            cands = sorted(votos.items(), key=lambda kv: -kv[1][3])
        cart = []
        for k, e in cands:
            if len(cart) >= mixMax: break
            if not (C[i][k] > 0) or not (liq[i][k] > 0): continue
            if nr and k in ontem: continue
            cart.append(k)
        carts[i] = cart
        ontem = set(cart)
        rs = [over[i+1][k] for k in cart]
        rs = [r for r in rs if np.isfinite(r)]
        if rs:
            out[i] = (sum(rs)/len(rs), len(rs), cart)
    return out, carts
